"""Reproduce the boolean-index error server-side with full traceback."""
import time

import numpy as np

from gr00t.policy.gr00t_policy import Gr00tPolicy

policy = Gr00tPolicy(
    embodiment_tag="libero_sim",
    model_path="/root/.cache/huggingface/hub/models--nvidia--GR00T-N1.7-LIBERO/snapshots/658540327860f93dd2cb9c1ed3e3b10fb792a0eb/libero_10",
    device="cuda:0",
)

img = np.random.default_rng(0).integers(0, 255, (1, 1, 224, 224, 3), dtype=np.uint8)


def st(v, d=1):
    return np.full((1, 1, d), v, dtype=np.float32)


obs_nested = {
    "video": {
        "image": img,
        "wrist_image": img,
    },
    "state": {
        "x": st(-0.04), "y": st(0.03), "z": st(0.82),
        "roll": st(2.9), "pitch": st(-0.55), "yaw": st(-0.16),
        "gripper": st(0.028, 2),
    },
    "language": {"annotation.human.action.task_description": [["pick up the black bowl"]]},
}

try:
    # timing loop: 5 policy inferences
    times = []
    for _ in range(5):
        t0 = time.perf_counter()
        a, info = policy.get_action(obs_nested)
        times.append((time.perf_counter() - t0) * 1000)
    print("OK action keys:", list(a.keys()))
    for k, v in a.items():
        print(k, np.asarray(v).shape)
    print("latency ms:", [f"{t:.0f}" for t in times])
except Exception as e:
    import traceback
    traceback.print_exc()
