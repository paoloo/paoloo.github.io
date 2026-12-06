---
title: "Running GR00T N1.7 on a Blackwell Box: An Open-Loop Eval, a Sim Rollout, and a ROS 2 Bridge"
date: 2026-12-06 09:00:00 -0300
author: paolo
layout: post
permalink: /2026/12/06/running-gr00t-n17-on-a-blackwell-box/
categories:
  - en-US
tags:
  - robotics
  - gr00t
  - nvidia
  - vla
  - ros2
  - docker
  - sim2real
---

NVIDIA announced GR00T 2 at CoRL 2026 and promised code and weights in December.
What is released today is its predecessor, GR00T N1.7: a 3-billion-parameter
vision-language-action model, weights on Hugging Face, Apache-2.0 code. I ran
N1.7 end to end on a 4-GPU Blackwell workstation: open-loop evaluation on
recorded episodes, a closed-loop rollout in simulation, and a ROS 2 bridge that
makes the policy callable from a robot stack.

The main point of this post is not the benchmarks. It is a discovery about how
the checkpoints are built. Every GR00T checkpoint declares a gated Hugging Face
backbone, `nvidia/Cosmos-Reason2-2B`, as its vision-language trunk. My token
could not download it, so I patched the configs to load an open Qwen3-VL model
instead, ran the evals, and re-ran them after the access request was approved,
expecting different numbers. They came back identical to the last decimal place.
The reason is simple and easy to miss: the checkpoint ships its entire trunk
internally, the download is overwritten at load, and the gate never mattered.
Everything else here is the infrastructure around that finding: what broke, the
observation contract the docs do not spell out, and a latency baseline for the
next experiments.

## The setup

The hardware is one machine with four RTX PRO 6000 Blackwell GPUs (96 GB each),
running the official `NVIDIA/Isaac-GR00T` repository under Docker. The repo ships
`docker/build.sh`, which builds a CUDA 12.8 image with torch 2.9, flash-attention,
and every pinned dependency inside the container. The build takes about 25 minutes
and produces a 40 GB image. One dependency rule is worth knowing up front: the
pinned `torchcodec` needs FFmpeg 4–7 and rejects FFmpeg 8.

Two things broke before anything ran:

- An unattended upgrade left the driver half-updated: userspace NVML 580.196, but
  the loaded kernel module was 580.178. `nvidia-smi` refused to start until a
  reboot loaded the matching kernel module.
- The demo data ships as git-lfs pointer files. Without `git-lfs`, each parquet
  file is a 131-byte pointer stub and the loader fails with "Parquet magic bytes
  not found", an error about the symptom, not the cause. `git lfs pull` turns the
  stubs into real 140 KB tables.

One model-level detail matters more than both. Every GR00T checkpoint, the base
model and every finetune, declares its vision-language backbone as
`nvidia/Cosmos-Reason2-2B`, a gated Hugging Face repo. My token passed the GR00T
repos but not that one: it returns 403 until you accept the license in a browser,
and the quick start does not warn you. My first move was to patch the checkpoint
configs and load the open `Qwen/Qwen3-VL-2B-Instruct` instead. Cosmos-Reason2 is
a Qwen3-VL derivative, so the loader accepts it and the action head stays real.
If you are following along: just request access first. Approval is automatic.

## Open-loop evaluation on DROID

The repo's quick start runs open-loop inference on two DROID episodes: feed the
recorded camera history and robot state, predict action chunks, and compare them
with what the teleoperator actually did. This is not a success-rate benchmark. It
measures how closely the policy reproduces recorded behavior, which makes it the
right first check that the pipeline runs correctly end to end.

Two episodes, 44 inference steps total:

| Episode | Steps | Action MSE | Action MAE |
|---|---|---|---|
| 0 | 21 | 0.0144 | 0.0773 |
| 1 | 25 | 0.0025 | 0.0330 |

Inference ran at about 183 ms per step in eager PyTorch (min 179, P90 190). NVIDIA
reports a median of 153 ms on an RTX 5090 for the same model, so the eager-mode
number is in the expected range for a workstation GPU. This is the *replanning*
rate, not the control rate: the robot executes a 16-step action chunk between
predictions, so a ~5 Hz replan sustains a ~30 Hz control loop.

The interesting result came after. Once the gate opened, I restored every original
config and re-ran this exact eval: same episodes, same seed, same script. The
numbers came back identical to the last decimal place, MSEs and per-step timing
alike. Two different vision-language trunks should not produce bit-identical
predictions, so something in my mental model was wrong.

My first guess was a cache accident: maybe the failed run had already downloaded
the real backbone before the gate error stopped it, and the stand-in never ran.
Checking that guess led to the real answer. I compared the loaded backbone
parameters between the two configs: all 493 trunk tensors are bit-identical. Then
I looked inside the checkpoint itself. Its safetensors contain the whole trunk,
all 494 tensors, language model layers included. The `model_name` field in the
config only selects which repo the loader downloads; the checkpoint's own weights
load on top and overwrite the download.

So the stand-in patch never changed a single active weight. Every number in this
post, from the first successful run onward, came from the real Cosmos-Reason2
trunk. The gate never blocked inference; it blocked a redundant 4.6 GB download.
The lesson generalizes cheaply: when a config names a weight source, verify that
the weights actually come from there. Load the model twice with different
sources, diff the loaded parameters, and the truth takes minutes to surface.

## Closed-loop in simulation (LIBERO)

The interesting test is closed-loop, where the policy sees the consequences of its
own actions. The repo ships adapters for SimplerEnv and LIBERO. I got LIBERO
working; SimplerEnv still segfaults on this machine, and I come back to it below.

LIBERO wraps robosuite/MuJoCo and renders headless through EGL. Its setup script
resolved 119 packages, installed MuJoCo 4.1.0, then downgraded to 3.3.1 and left
one stale plugin, `libsdf_plugin.so`, built against 4.1.0. The first
`import mujoco` then fails complaining about a library file that is right there on
disk. The error names the symptom, not the cause; deleting the stale plugin and
stale shared object fixed it.

With the environment up, I ran the finetuned `GR00T-N1.7-LIBERO` checkpoint
(`libero_10` variant) through the client-server rollout: policy server on port
5555, four episodes, 300 steps each. It completed in 167 seconds and recorded a
video of every episode. Success rate: 0 of 4. The re-run after the gate opened
gave the same 0/4, which follows from the DROID finding: both runs used the same
weights.

What does 0 of 4 mean? Much less than it appears to. Four episodes of one task is
a smoke test, not a benchmark. The 70–95% success rates on the model card come
from a locked-down eval protocol: per-task seeds, scene lockstep, hundreds of
episodes. The issue tracker documents users moving single-task results by 30–40
points through protocol details alone. What my run establishes is the path:
sim → observation → ZMQ → GPU inference → action chunk → sim. An honest
success-rate number needs the protocol done right, and that is the first item on
the experiment ladder at the end.

For the record, SimplerEnv segfaults inside SAPIEN's pinocchio inverse-kinematics
call on this EPYC machine. The gdb backtrace shows a NULL function pointer through
pybind11's Eigen type caster. The same SAPIEN ManiSkill2 stack works elsewhere, so
I treat this as an environment-specific bug, not a GR00T problem.

## The ROS 2 bridge

The experiment I want next measures what happens to a policy when the network
between robot and inference server degrades. For that, the policy must be callable
from a robot-side process. GR00T already works client-server over ZMQ: the robot
sends observations, the server returns an action chunk. I wrote a small ROS 2 node,
`groot_ros_bridge.py`, that bridges that protocol to topics:

- Subscribes: `/groot/obs/image` (sensor_msgs/Image), `/groot/obs/state`
  (Float32MultiArray), `/groot/obs/language` (String)
- Publishes: `/groot/action` (the flattened 16-step chunk per key),
  `/groot/latency_ms` (measured round-trip)

The observation contract took several round trips to get right, so it is worth
writing down. The sim wrapper expects *flat* keys: `video.image` and
`video.wrist_image` as `(B=1, T=1, H, W, 3)` uint8; `state.x` through `state.yaw`
as `(B=1, T=1, 1)` float32; `state.gripper` as `(B=1, T=1, 2)`, two dimensions for
the gripper and one for everything else. The state values must sit inside the
dataset's training statistics, or normalization fails. The instruction goes in as
a plain Python list, `["task text"]`. Replies are a two-element list
`[action_dict, info]`, each action value a msgpack-numpy encoded `(1, 16, 1)`
array. The shape errors are terse; the shapes above are the contract.

End to end through ROS: fake camera and state publishers at 10 Hz, the bridge
relaying to the policy server, action chunks returning on `/groot/action`. Latency
settled at 92–105 ms per call.

## What this buys

1. **A working N1.7 pipeline on my own hardware**: environment, data contract,
   server-client split, ROS 2 entry point. When GR00T 2 weights drop this month,
   swapping checkpoints is the only change.
2. **The instrumentation for the impaired-link experiment**: the bridge already
   measures per-call latency, and the client-server split means I can put
   `tc/netem` between the two containers and degrade the link on purpose. Policy
   servers over 4G/Starlink are a real deployment pattern, and nobody publishes
   their link budget.
3. **A baseline to beat**: 183 ms/step eager, ~100 ms round-trip through the
   bridge, 10 Hz replanning. TensorRT, FP8, and the faster model variant now have
   something to be measured against.

The full experiment ladder (the clock experiment, the link-budget experiment, the
$200-arm test) is queued in `IDEAS.md`. First item: a proper LIBERO eval run, with
per-task seeds, scene lockstep, and enough episodes to trust the number, because
the 0/4 above is a smoke-test result wearing a benchmark's clothes.

**Companion files:**
[`groot_ros_bridge.py`](/uploads/2026/12/groot_ros_bridge.py) (ROS 2 bridge node),
[`groot_zmq_smoke.py`](/uploads/2026/12/groot_zmq_smoke.py) (protocol smoke test),
[`repro_bool_err.py`](/uploads/2026/12/repro_bool_err.py) (state-shape repro). The
config patcher ([`patch_groot_backbone.py`](/uploads/2026/12/patch_groot_backbone.py))
turned out to be unnecessary and stays only as the record of the experiment.
