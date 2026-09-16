---
layout: post
title: "Swarming Is a Claim, Not a Capability (Yet)"
date: 2026-09-16 12:00:00 -0300
author: paolo
layout: post
permalink: /2026/09/16/swarming-is-a-claim-not-a-capability/
categories:
  - en-US
tags:
  - robotics
  - swarms
  - defense
  - uav
  - simulation
  - python
excerpt: "Defense-market 'swarms' have distributed geometry but centralized authority. I built a paired-seed comms audit of three swarm architectures and swept link loss and delay until each one stopped being what its name claims."
---

The defense-market pitch deck version of "swarming" is a flock of cheap
drones that thinks together, plans together, and keeps fighting when you cut
the network. The version that actually flies today is closer to this: one
leader (or one operator console) holds the task table, a mesh radio pushes
telemetry around, and the followers execute. The geometry is distributed.
The authority is not.

That is a measurable statement. So I built a small world with three
coordination architectures on identical footing, swept the comms impairment
until each architecture stopped being what its name claims, and audited
where the "decentralized" claim survives. The result: the decentralized
architecture is the one that degrades *first*, and the reason is a property
of information, not intelligence.

The complete script is [here](/uploads/2026/09/swarm_audit.py).

## The audit, not the demo

Three architectures run in the same world:

- **central**: a leader hears drone positions over a star uplink (through
  the same lossy channel), assigns tasks greedily, and pushes the table
  down. A drone that loses the leader for a few update periods falls back to
  nearest-task autonomy, and that fallback is counted, not hidden.
- **leaderless**: no leader, no shared table. Every drone publishes its
  position, its claim, and the completions it knows about; every drone
  computes its *own* assignment from its *own* view. When views disagree,
  two drones can chase the same task. That waste is measured as **dup**: the
  fraction of simulation steps in which two or more drones fly the same
  task.
- **lonewolf**: the floor. No comms at all: each drone flies to the nearest
  task, learns nothing, shares nothing.

The information model is deliberately generous to everyone. Task *positions*
are common knowledge, as if an ISR feed had published them; what travels over
the mesh is *state*, meaning claims and completions, with Poisson delay τ and
per-step drop probability p. A completion is known to a drone only if it did
it or heard about it. Nobody cheats.

Pairing is what makes the comparison trustworthy, and it is the same
discipline I argued for in the CubeSat simulator post. For a given seed, all
three architectures see identical drone starts, identical task arrival
times, and identical drop and delay draws. When leaderless falls apart at
p = 0.7 and central does not, that difference is architecture, not scenery.
Each cell of the sweep holds twenty seeds, 900-second episodes, 8 drones,
and roughly 59 to 100 tasks per episode, and the paired deltas carry 95%
confidence intervals.

## What the sweep says

Eight drones, twenty seeds, paired channel realizations. τ is the mean
message delay in seconds; p is the per-step link drop probability.

<figure class="wp-block-image"><img src="{{ site.baseurl }}/uploads/2026/09/swarm-audit-curves.png" alt="Three panels showing mean latency, duplicate-task fraction, and leader/informed fraction for central, leaderless, and lone-wolf swarm architectures as link drop probability and delay increase" /><figcaption>Left: mean task latency. Middle: fraction of steps where two or more drones fly the same task. Right: fraction of decisions made on live leader tasking (central) or on peer data fresh enough to bid with (leaderless). The lone wolf is flat because it never had any information to lose.</figcaption></figure>

Read the middle panel first, because it is the one the marketing never
shows.

**At zero impairment the decentralized swarm is *better* than the leader.**
Leaderless latency is 15.8 s against central's 16.9 s, duplicates are zero
for both, and the paired delta is −1.1 s ± 0.6 (95% CI, n = 20). Consensus
gossip at a 2-second publish cadence is simply a faster allocation loop than
a leader that re-plans on cadence. This is the part of the story the deck
gets right.

**The decentralized architecture degrades first.** As the channel gets
worse, leaderless dup climbs smoothly: 0.04 at (p = 0.1, τ = 2), 0.18 at
(0.2, 5), 0.41 at (0.3, 10), 0.64 at (0.4, 20), 0.81 at (0.6, 15), 0.91 at
(0.7, 25). Central's dup stays at 0.00–0.01 through the entire moderate
range. The reason is the shape of the staleness, not its amount. The leader
holds *one* stale view and applies it consistently to everyone; the
leaderless swarm holds *eight* stale views applied locally, and disagreement
is the product of the differences. Same information, different failure mode:
central fails late but discretely, leaderless fails early but gracefully.
The graceful mode is wasted flights, which in an attritable mass means
fuel and airframe-hours burned on targets two of your drones already killed.

**Latency is where leaderless really pays.** Mean task latency is 17.2 s for
central against 34.9 s for leaderless at (p = 0.7, τ = 25), and 17.8 s
against 50.9 s at (p = 0.8, τ = 20). The paired deltas are 17.7 s ± 3.7 and
33.2 s ± 7.3. In the last cell the leaderless swarm's 90th-percentile latency
is 106 s: some tasks sit contested for nearly two minutes while drones
re-bid on stale state. The informed fraction, the share of decisions made
on data fresh enough to bid with, collapses to 0.31, while central keeps
0.79 of its drones on live leader tasking. Task completion follows the same
order: 0.98 for central, 0.93 for leaderless, 0.90 for the lone wolf.

**The lone wolf is the honest floor, and it is embarrassing.** Mean latency
59 s, 90th percentile 133 s, duplicates on 97% of steps. With no awareness,
six of the eight drones converge on the same attractive task while the rest
of the field starves. "Autonomy without comms" is not a fallback posture; it
is a specific failure mode with a number on it.

So the first result: **decentralization is not a free
upgrade you bolt on.** It buys a faster loop in good conditions and sells
contested state in bad ones. The claim "our swarm is decentralized,
therefore resilient" is backwards in the regime that matters, which
is the regime where the adversary is jamming you.

## Why central degrades late

At first glance the centralized architecture wins the sweep. Look at *how*
it holds up.

The leader re-plans on cadence using whatever last arrived. A stale position
is wrong by at most staleness × 10 m/s, the capture radius is 20 m, and the
re-plan interval is short, so the leader's plan stays self-consistent even
as it goes deaf. Duplicates only appear once drones start falling back to
autonomy: dup 0.11 with 97% of drones still on leader tasking at
(p = 0.6, τ = 15), then dup 0.56 with 79% on tasking at (p = 0.8, τ = 20).
In other words, **central stays clean as long as it stays central.** Its
degradation is the one the decentralization people fear. Nothing in the
architecture gets gradually worse; instead it *converts*, silently, into a
partial lone-wolf swarm with a leader attached to whatever is left. The
lone-wolf numbers above are what that conversion converges toward.

## So how would we actually acquire true decentralization?

Not by adding intelligence. Auction allocation, consensus, and flocking
were worked out twenty years ago, and my debate-swarm post already
showed that a 270M-parameter model can carry the argument. The audit says
the binding constraint is *information*: what a drone knows, how old it is,
and what happens when two drones know different things. That gives a
concrete acquisition list, in order.

**1. Cost the link before you claim the swarm.** Publish the numbers the
architecture actually assumes: publish cadence, tolerable staleness, drop
tolerance, and the dup/latency curve under impairment. That is the figure
above, but from your flight data. A swarm vendor who cannot show you a dup
curve is selling you the p = 0 column. My June and October posts made this
argument in theory; the audit makes it empirical. The same swarm that looks
flawless at p = 0.2 wastes 41% of its steps on duplicate coverage at p = 0.3
with 10-second delays.

**2. Engineer for disagreement, not against it.** The leaderless failure
mode is not collision or deadlock. It is *contested state*: two drones both
certain they own task 17. The real fixes live at the protocol level: claims
with TTLs, hysteresis on re-bidding so a drone does not switch for a marginal
gain, and explicit yield messages when a closer bidder announces itself.
None of that is AI. All of it is the difference between 0.41 and 0.04 dup at
the same impairment.

**3. Leaders are load-bearing, so degrade them loudly.** Central's quiet
conversion into a partial lone-wolf swarm is the most dangerous behavior in
the whole dataset, because nothing in the telemetry flags it. If you must
run leader-based, and the human-command loop requires it today, the
requirement is not "resilient swarm." It is "leader-loss transitions are
detected, announced, and drilled," with the fallback fraction as a
first-class telemetry channel.

**4. Verification is the actual missing capability.** The gap between deck
and flight persists not because nobody can code auction allocation on a
Jetson. It persists because the remaining single points of failure are
institutional: the operator stays in the loop because *accountability* lives
there, and no certification framework exists for a system whose behavior
emerges from eight mutually synchronized local views instead of one order.
Decentralization is also a counter-counter-UAS feature, since a leaderless
swarm has no leader to decapitate. That is why the verification
problem is a security problem, and why it, not the algorithm, is the long
pole.

The one-line answer to "how would we acquire true decentralization":
**fly the dup curve, not the demo.** Any swarm vendor can look decentralized
at p = 0. The capability lives in the degradation region. It is measurable,
it is mostly unglamorous protocol engineering, and it needs a verification
story the command chain can accept.

## What this little model does not claim

Scope honesty first, because the defense space runs on hype in both
directions.

- The arena is 2-D and toroidal, drones are kinematic point masses, and
  there is no threat model, no attrition, no sensing error, and only 8
  agents. The numbers are directional evidence about *information
  structure*, not operational predictions.
- The leader's fallback is an idealized "nearest task" rule; a real fallback
  would be worse than modeled, because it would also lack current task
  positions.
- Central allocation is greedy and leaderless allocation is first-bid.
  Neither is a top-tier optimizer, and that is fine: both are
  representative of how fielded and published systems actually behave, and
  the impairment sweep, not the optimizer, is the experiment.
- The comms model is a broadcast mesh with independent per-step drops and
  Poisson delay. Real contested links are worse: burst jamming correlates
  drops in time, and correlated drops hit consensus harder than independent
  ones.

Everything cited above is reproducible with `python3 swarm_audit.py --seeds
20` (about 40 seconds, no GPU) and the CSV in the uploads folder. The
paired-seed discipline means every number is a same-weather comparison. That
is the standard the marketing should be held to, and it is the standard I
can meet from a laptop, which is itself a statement about how far the field
is from the deck.

**Companion files:**
[`swarm_audit.py`](/uploads/2026/09/swarm_audit.py) (the audit: world, comms
layer, three architectures, sweep runner),
[`swarm_audit_results.csv`](/uploads/2026/09/swarm_audit_results.csv)
(540 episodes, one row per architecture × impairment × seed).
