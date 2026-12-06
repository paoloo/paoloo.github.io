#!/usr/bin/env python3
"""ZMQ smoke test v2: correct nested observation format + exact modality keys.

Observation contract for the libero_sim embodiment of GR00T-N1.7-LIBERO:
  video.image, video.wrist_image : (B=1, T=1, H, W, 3) uint8
  state.x/y/z/roll/pitch/yaw     : (1, 1, 1) float32
  state.gripper                  : (1, 1, 2) float32   (2-D gripper state)
  language: nested list [[ "task description" ]]
"""
import time

import msgpack
import msgpack_numpy as mnp
import numpy as np
import zmq

ctx = zmq.Context()
s = ctx.socket(zmq.REQ)
s.setsockopt(zmq.RCVTIMEO, 60000)
s.connect("tcp://127.0.0.1:5555")

rng = np.random.default_rng(0)
img = rng.integers(0, 255, (1, 1, 224, 224, 3), dtype=np.uint8)


def st(v, d=1):
    return np.full((1, 1, d), v, dtype=np.float32)


obs = {
    # flat sim format (Gr00tSimPolicyWrapper): video.<key>, state.<key>
    "video.image": img,
    "video.wrist_image": img,
    "state.x": st(-0.04), "state.y": st(0.03), "state.z": st(0.82),
    "state.roll": st(2.9), "state.pitch": st(-0.55), "state.yaw": st(-0.16),
    "state.gripper": st(0.028, 2),
    "annotation.human.action.task_description": ["pick up the black bowl"],
}

req = {"endpoint": "get_action", "data": {"observation": obs}}
t0 = time.perf_counter()
s.send(msgpack.dumps(req, default=mnp.encode))
r = msgpack.loads(s.recv(), raw=False)
dt = (time.perf_counter() - t0) * 1000
if isinstance(r, dict):
    print("status:", r.get("status"), "| error:", str(r.get("error"))[:200])
    d = r.get("data")
else:
    # successful replies return the payload directly (list/tuple of [action, info])
    print("reply type:", type(r).__name__)
    d = r
if isinstance(d, (list, tuple)) and len(d) == 2:
    action, info = d
elif isinstance(d, dict) and "action" in d:
    action, info = d["action"], d.get("info", {})
else:
    action, info = None, None
if action is not None:
    if isinstance(action, dict):
        for k, v in action.items():
            dec = mnp.decode(v) if isinstance(v, (bytes, dict)) else np.asarray(v)
            arr = np.asarray(dec)
            print(k, arr.shape, "first:", arr.ravel()[:3])
    else:
        print("action shape:", np.asarray(mnp.decode(action) if isinstance(action, bytes) else action).shape)
if isinstance(info, dict):
    print("info keys:", list(info.keys())[:6])
print(f"round-trip: {dt:.1f} ms")
s.close()
