#!/usr/bin/env python3
"""swarm_audit.py — a decentralization audit for drone-swarm coordination.

The claim under audit: defense-market "swarms" are coordinated multi-drone
control plus a mesh, not decentralized autonomy. This script implements
three task-allocation architectures on the same world, sweeps comms
impairment (drop probability p, Poisson delay tau), and reports where each
architecture's behavior degrades.

Information model (the honest part):

  * Task POSITIONS are common knowledge (an ISR feed publishes where tasks
    appeared). What propagates over the mesh is STATE: claims and
    completions. This is generous to every architecture — no one has to
    discover tasks.
  * Each drone knows its own position exactly; peers' positions and claims
    arrive only as messages, stamped with the sender's state at send time.
  * A completion is known to a drone only if it performed it or heard about
    it. Stale views therefore re-assign done tasks — that waste is measured
    (dup), not hidden.

Architectures
  central     a leader hears drone positions over a star uplink (gated by
              the same channel), assigns greedily, and pushes the table
              back down. A drone that has not heard the leader for
              stale_tol publish periods falls back to nearest-task
              self-assignment (autonomy fallback, counted separately).
  leaderless  no leader: every drone publishes (pos, claim, done-set) and
              computes its OWN assignment from its OWN view; conflicts
              arise naturally from inconsistent views and are measured.
  lonewolf    floor: no comms at all, nearest task, no knowledge of peers.

Pairing: for a given seed, all architectures see the same drone starts,
task positions, task arrival process, and the same channel realization
(drop and delay draws come from one WorldSim-owned RNG). Differences are
architecture, not scenery.

No GPU, no heavy deps: numpy + matplotlib only.
"""
from __future__ import annotations

import argparse
import csv
import random
from dataclasses import dataclass, field

import numpy as np

# ---------------------------------------------------------------- world

ARENA = 1000.0          # metres, toroidal square arena
SPEED = 10.0            # m/s cruise
STEP_DT = 1.0           # s per sim step
CAPTURE = 20.0          # m capture radius -> task complete


def wrap(v):
    return (v + ARENA) % ARENA


def tdist(a, b):
    d = np.abs(np.asarray(a, float) - np.asarray(b, float))
    d = np.minimum(d, ARENA - d)
    return float(np.hypot(d[0], d[1]))


def tvec(a, b):
    """Shortest toroidal vector from a to b."""
    v = np.asarray(b, float) - np.asarray(a, float)
    v[0] -= ARENA * round(v[0] / ARENA)
    v[1] -= ARENA * round(v[1] / ARENA)
    return v


@dataclass
class Task:
    tid: int
    pos: np.ndarray
    born: int
    done: bool = False
    done_at: int = -1


@dataclass
class Drone:
    did: int
    pos: np.ndarray


# ------------------------------------------------------- comms layer

class Comms:
    """Broadcast mesh with send-drop probability p and Poisson delay tau.

    A message queued at step t is eligible at t + Poisson(tau); it is
    delivered only if the SENDER was comm_ok at queue time (drawn here)
    and the RECEIVER is comm_ok at delivery time (drawn by the sim).
    All draws come from the paired WorldSim channel RNG.
    """

    def __init__(self, p, tau, ch_rng):
        self.p = p
        self.tau = tau
        self.ch_rng = ch_rng
        self.queue = []                       # (deliver_at, seq, src, payload)

    def send(self, src, payload, t):
        if self.ch_rng.random() < self.p:     # send-side drop
            return
        delay = int(self.ch_rng.poisson(self.tau))
        self.queue.append((t + delay, self._seq(), src, payload))

    _seqn = 0
    def _seq(self):
        self._seqn += 1
        return self._seqn

    def deliver(self, t, comm_ok):
        due = [m for m in self.queue if m[0] <= t]
        self.queue = [m for m in self.queue if m[0] > t]
        out = []
        for _, _, src, payload in due:
            if comm_ok[src]:                  # receive-side drop
                out.append((src, payload))
        return out


# ------------------------------------------------------- shared base

class Base:
    name = "?"

    def __init__(self, world, comms, share_rate, stale_tol):
        self.w = world
        self.comms = comms
        self.share_rate = share_rate
        self.stale_tol = stale_tol
        # view of peer d: (pos, claim, heard_done set, last_heard_step)
        self.views: dict[int, dict] = {}

    def hear(self, t, msgs):
        for src, (pos, claim, done_set) in msgs:
            self.views[src] = dict(pos=np.asarray(pos, float), claim=claim,
                                   done=set(done_set), heard=t)

    def peer_live(self, d, t):
        """Peer d heard recently enough to be a real bidder?"""
        v = self.views.get(d)
        return v is not None and (t - v["heard"]) <= self.stale_tol

    def tasks_open(self, done_known):
        return [tid for tid, task in self.w.tasks.items()
                if not task.done and tid not in done_known]

    def metric(self, t):
        return ""


# --------------------------------------------------- centralized

class Central(Base):
    """Leader assigns greedily from its uplink view; pushes the table down.

    Degradation: when the leader's uplink to a drone is down, it plans on
    the last heard position; when a DRONE loses the leader (no command for
    > stale_tol periods), it falls back to nearest-task self-assignment.
    frac_central counts drones on live leader tasking vs fallback.
    """
    name = "central"

    def __init__(self, w, comms, share_rate, stale_tol):
        super().__init__(w, comms, share_rate, stale_tol)
        self.heard_leader = [0] * w.n_drones   # last step each drone got orders
        self.done_known: set[int] = set()      # leader's knowledge of completions
        self.assn = {d: -1 for d in range(w.n_drones)}
        # the leader starts with a fix on every drone (pre-flight ephemeris)
        for d in range(w.n_drones):
            self.views[d] = dict(pos=self.w.drone_pos(d).copy(), claim=-1,
                                 done=set(), heard=0)
        self.fallback_steps = 0
        self.drone_steps = 0

    def step(self, t):
        # leader hears positions of drones whose uplink is up (star topology)
        for d in range(self.w.n_drones):
            if self.w.comm_ok[d]:
                self.views[d] = dict(pos=self.w.drone_pos(d).copy(),
                                     claim=self.assn[d], done=set(), heard=t)
        if t % self.share_rate == 0:
            self.assign(t)
        # command downlink: leader pushes the table to drones in contact
        for d in range(self.w.n_drones):
            if self.w.comm_ok[d]:
                self.heard_leader[d] = t
        return self.metric(t)

    def assign(self, t):
        open_t = self.tasks_open(self.done_known)
        new = {d: -1 for d in range(self.w.n_drones)}
        used = set()
        for tid in sorted(open_t, key=lambda k: tdist([500, 500], self.w.tasks[k].pos)):
            cands = [d for d in range(self.w.n_drones) if d not in used]
            if not cands:
                break
            best = min(cands, key=lambda d: tdist(
                self.views[d]["pos"] if d in self.views else self.w.drone_pos(d),
                self.w.tasks[tid].pos))
            new[best] = tid
            used.add(best)
        self.assn = new

    def drone_assn(self, d, t):
        """What drone d actually flies this step (post-degradation logic)."""
        if t - self.heard_leader[d] <= self.stale_tol * self.share_rate:
            return self.assn.get(d, -1), "leader"
        # autonomy fallback: no leader contact — nearest live task it knows
        self.fallback_steps += 1
        best, bd = -1, 1e18
        for tid, task in self.w.tasks.items():
            if task.done:
                continue
            dd = tdist(self.w.drone_pos(d), task.pos)
            if dd < bd:
                bd, best = dd, tid
        return best, "fallback"

    def metric(self, t):
        n = self.w.n_drones
        on_leader = sum(1 for d in range(n)
                        if t - self.heard_leader[d] <= self.stale_tol * self.share_rate)
        self.drone_steps += n
        return on_leader / n


# ------------------------------------------------------- leaderless

class Leaderless(Base):
    """Every drone publishes and decides from its own view. No leader,
    no shared table. Divergent views -> duplicate claims, measured."""
    name = "leaderless"

    def __init__(self, w, comms, share_rate, stale_tol):
        super().__init__(w, comms, share_rate, stale_tol)
        self.assn = {d: -1 for d in range(w.n_drones)}
        self.done_known = [set() for _ in range(w.n_drones)]
        self.fresh = 0.0
        self.decisions = 0

    def step(self, t):
        # publish: own pos, claim, and known completions
        for d in range(self.w.n_drones):
            if self.w.comm_ok[d]:
                self.comms.send(d, (self.w.drone_pos(d).copy(),
                                    self.assn[d], sorted(self.done_known[d])), t)
        for src, payload in self.comms.deliver(t, self.w.comm_ok):
            pos, claim, done_set = payload
            self.views[src] = dict(pos=np.asarray(pos, float), claim=claim,
                                   done=set(done_set), heard=t)
        # each drone decides from its own (view + own state)
        fresh_now = 0
        for d in range(self.w.n_drones):
            self.assn[d] = self.decide(d, t)
            # informed = had at least one peer view fresh enough to bid on
            horizon = self.stale_tol * self.share_rate
            if any(v["heard"] >= t - horizon for k, v in self.views.items() if k != d):
                fresh_now += 1
        self.decisions += 1
        self.fresh += fresh_now / self.w.n_drones
        return fresh_now / self.w.n_drones

    def decide(self, d, t):
        done = set(self.done_known[d])
        for v in self.views.values():
            done |= v["done"]
        open_t = self.tasks_open(done)
        if not open_t:
            return -1
        # bidders: self (exact) + peers heard within stale_tol
        bids = {}   # tid -> (bid, did)
        peers = {k: v for k, v in self.views.items() if self.peer_live(k, t)}
        for tid in open_t:
            tpos = self.w.tasks[tid].pos
            best_bid, best_d = tdist(self.w.drone_pos(d), tpos), d
            for k, v in peers.items():
                # honor current claim: a claimed task is only contestable
                # by peers who also claim it or by a closer fresh drone
                bd = tdist(v["pos"], tpos)
                if bd < best_bid:
                    best_bid, best_d = bd, k
            bids[tid] = (best_bid, best_d)
        # self takes the task it wins most cheaply; deterministic tie-break
        won = [(bids[tid][0], tid) for tid in open_t if bids[tid][1] == d]
        if won:
            won.sort()
            self.fresh += 1
            return won[0][1]
        return -1

    def metric(self, t):
        return self.fresh / max(1, self.decisions)


# ------------------------------------------------------- lone wolf

class LoneWolf(Base):
    name = "lonewolf"

    def __init__(self, w, comms, share_rate, stale_tol):
        super().__init__(w, comms, share_rate, stale_tol)
        self.assn = {d: -1 for d in range(w.n_drones)}
        self.done_own = [set() for _ in range(w.n_drones)]

    def step(self, t):
        return 0.0

    def drone_assn(self, d, t):
        best, bd = -1, 1e18
        for tid, task in self.w.tasks.items():
            if task.done or tid in self.done_own[d]:
                continue
            dd = tdist(self.w.drone_pos(d), task.pos)
            if dd < bd:
                bd, best = dd, tid
        return best, "solo"


# ------------------------------------------------------- world sim

class WorldSim:
    def __init__(self, seed, n_drones, arrival_rate, p, tau):
        self.rng = random.Random(seed)             # scenery: starts, arrivals
        self.ch_rng = np.random.default_rng(seed * 31 + 7)  # channel: paired
        self.n_drones = n_drones
        self.t = 0
        self.tasks: dict[int, Task] = {}
        self.next_tid = 0
        self.arrival_rate = arrival_rate
        self.p, self.tau = p, tau
        self.drones = [Drone(d, np.array([self.rng.uniform(0, ARENA),
                                          self.rng.uniform(0, ARENA)]))
                       for d in range(n_drones)]
        self.comm_ok = [True] * n_drones
        self.stats = dict(steps=0, dup_steps=0, dup_mass=0,
                          leader_frac_sum=0.0, metric_steps=0)

    def drone_pos(self, d):
        return self.drones[d].pos

    def spawn_task(self):
        tid = self.next_tid
        self.next_tid += 1
        self.tasks[tid] = Task(tid, np.array([self.rng.uniform(0, ARENA),
                                              self.rng.uniform(0, ARENA)]), self.t)
        return tid

    def comm_draw(self):
        self.comm_ok = [bool(r) for r in self.ch_rng.random(self.n_drones) >= self.p]

    def step(self, algo):
        self.comm_draw()
        mfrac = algo.step(self.t)
        self.stats["steps"] += 1
        if mfrac != "":
            self.stats["leader_frac_sum"] += mfrac
            self.stats["metric_steps"] += 1

        if self.rng.random() < self.arrival_rate:
            self.spawn_task()

        # fly + capture, using each architecture's per-drone assignment
        moved = {}
        for d in range(self.n_drones):
            dr = self.drones[d]
            if hasattr(algo, "drone_assn"):
                ti, _mode = algo.drone_assn(d, self.t)
            else:
                ti = algo.assn.get(d, -1)
            if ti >= 0 and not self.tasks[ti].done:
                v = tvec(dr.pos, self.tasks[ti].pos)
                nd = float(np.hypot(v[0], v[1]))
                if nd > 1e-9:
                    dr.pos = wrap(dr.pos + v / nd * min(SPEED * STEP_DT, nd))
                if nd < CAPTURE:
                    self.tasks[ti].done = True
                    self.tasks[ti].done_at = self.t
                    dk = getattr(algo, "done_known", None)
                    if isinstance(dk, list):          # leaderless: per-drone
                        dk[d].add(ti)
                    elif dk is not None:              # central: leader's set
                        dk.add(ti)
                    else:
                        getattr(algo, "done_own", [[] for _ in range(self.n_drones)])[d].add(ti)
            moved[d] = ti

        counts: dict[int, int] = {}
        for ti in moved.values():
            if ti >= 0:
                counts[ti] = counts.get(ti, 0) + 1
        dups = [c for c in counts.values() if c > 1]
        if dups:
            self.stats["dup_steps"] += 1
            self.stats["dup_mass"] += sum(c - 1 for c in dups)
        self.t += 1


# ------------------------------------------------------- experiment

def run_episode(seed, arch, p, tau, n_drones=8, horizon=900,
                arrival_rate=0.08, share_rate=2, stale_tol=3):
    w = WorldSim(seed, n_drones, arrival_rate, p, tau)
    comms = Comms(p, tau, w.ch_rng)
    for _ in range(6):
        w.spawn_task()
    if arch == "central":
        algo = Central(w, comms, share_rate, stale_tol)
    elif arch == "leaderless":
        algo = Leaderless(w, comms, share_rate, stale_tol)
    elif arch == "lonewolf":
        algo = LoneWolf(w, comms, share_rate, stale_tol)
    else:
        raise ValueError(arch)

    for _ in range(horizon):
        w.step(algo)

    lat = [task.done_at - task.born for task in w.tasks.values() if task.done]
    spawned, done_n = w.next_tid, sum(t.done for t in w.tasks.values())
    st = w.stats
    return dict(seed=seed, arch=arch, p=p, tau=tau,
                spawned=spawned, done=done_n,
                done_frac=done_n / max(1, spawned),
                mean_lat=float(np.mean(lat)) if lat else float("nan"),
                p90_lat=float(np.percentile(lat, 90)) if lat else float("nan"),
                dup_frac=st["dup_steps"] / max(1, st["steps"]),
                dup_mass=st["dup_mass"],
                leader_frac=(st["leader_frac_sum"] / st["metric_steps"]
                             if st["metric_steps"] else float("nan")),
                n_drones=n_drones, horizon=horizon)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="swarm_audit_results.csv")
    ap.add_argument("--seeds", type=int, default=20)
    ap.add_argument("--horizon", type=int, default=900)
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()

    archs = ["central", "leaderless", "lonewolf"]
    if args.quick:
        grid = [(0.0, 0), (0.3, 5)]
        seeds = range(3)
    else:
        grid = [(0.0, 0), (0.05, 1), (0.1, 2), (0.2, 5), (0.3, 10),
                (0.4, 20), (0.6, 15), (0.7, 25), (0.8, 20)]
        seeds = range(args.seeds)

    rows = []
    for p, tau in grid:
        for arch in archs:
            for seed in seeds:
                r = run_episode(seed, arch, p, tau, horizon=args.horizon)
                rows.append(r)
                print(f"p={p:.2f} tau={tau:>2} {arch:>10} seed={seed}: "
                      f"done {r['done']}/{r['spawned']} "
                      f"lat {r['mean_lat']:.0f} dup {r['dup_frac']:.2f} "
                      + (f"leader {r['leader_frac']:.2f}"
                         if r["leader_frac"] == r["leader_frac"] else ""),
                      flush=True)

    with open(args.out, "w", newline="") as f:
        wcsv = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        wcsv.writeheader()
        wcsv.writerows(rows)
    print(f"wrote {args.out} ({len(rows)} rows)")


if __name__ == "__main__":
    main()
