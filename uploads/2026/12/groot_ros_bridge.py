#!/usr/bin/env python3
"""ROS 2 bridge node: GR00T policy server (ZMQ, port 5555) <-> ROS 2 topics.

Verified working protocol (smoke-tested end-to-end from a separate container):
  - Flat sim observation format via Gr00tSimPolicyWrapper:
      video.<key>  : np.uint8 (B=1, T=1, H, W, 3)
      state.<key>  : np.float32 (B=1, T, D)  [gripper is (1,1,2) for libero_sim]
      annotation.human.action.task_description : list[str] len B
  - Reply is a 2-list [action_dict, info]; action values are msgpack-numpy
    encoded arrays of shape (B, action_horizon=16, D).
  - Round-trip ~100 ms (random obs) on RTX PRO 6000 Blackwell.

Subscribes: /groot/obs/image (sensor_msgs/Image), /groot/obs/state,
            /groot/obs/language (std_msgs/String)
Publishes:  /groot/action (per-key arrays, flattened), /groot/latency_ms

For experiment E2 (impaired link) run this bridge on a *different* machine or
container from the policy server and shape the path with tc/netem.
"""
import time

import msgpack
import msgpack_numpy as mnp
import numpy as np
import rclpy
from cv_bridge import CvBridge
from rclpy.node import Node
from sensor_msgs.msg import Image
from std_msgs.msg import Float32MultiArray, String


class Gr00tRosBridge(Node):
    def __init__(self):
        super().__init__("gr00t_ros_bridge")
        self.declare_parameter("server_host", "127.0.0.1")
        self.declare_parameter("server_port", 5555)
        self.declare_parameter("image_size", [224, 224])
        self.declare_parameter("state_keys", ["x", "y", "z", "roll", "pitch", "yaw"])
        self.declare_parameter("gripper_dim", 2)
        self.declare_parameter("default_language", "pick up the black bowl")

        host = self.get_parameter("server_host").value
        port = self.get_parameter("server_port").value
        self.image_size = tuple(self.get_parameter("image_size").value)
        self.state_keys = list(self.get_parameter("state_keys").value)
        self.gripper_dim = int(self.get_parameter("gripper_dim").value)
        self.language = self.get_parameter("default_language").value

        import zmq

        self.ctx = zmq.Context()
        self.socket = self.ctx.socket(zmq.REQ)
        self.socket.setsockopt(zmq.RCVTIMEO, 30000)
        self.socket.connect(f"tcp://{host}:{port}")
        self.get_logger().info(f"ZMQ connected to {host}:{port}")

        self.bridge = CvBridge()
        self._image = None
        self._state: dict[str, np.ndarray] = {}

        self.create_subscription(Image, "/groot/obs/image", self._on_image, 10)
        self.create_subscription(Float32MultiArray, "/groot/obs/state", self._on_state, 10)
        self.create_subscription(String, "/groot/obs/language", self._on_language, 10)
        self.action_pub = self.create_publisher(Float32MultiArray, "/groot/action", 10)
        self.latency_pub = self.create_publisher(Float32MultiArray, "/groot/latency_ms", 10)
        self.timer = self.create_timer(0.1, self._tick)  # 10 Hz replan
        self._n_calls = 0

    def _on_image(self, msg: Image):
        img = self.bridge.imgmsg_to_cv2(msg, "rgb8")
        img = cv2_resize(img, self.image_size)
        self._image = img[None, None]  # (B=1, T=1, H, W, C)

    def _on_state(self, msg: Float32MultiArray):
        vals = np.asarray(msg.data, dtype=np.float32)
        for i, k in enumerate(self.state_keys):
            self._state[f"state.{k}"] = np.full((1, 1, 1), vals[i], dtype=np.float32)
        if len(vals) > len(self.state_keys):
            g = np.asarray(vals[len(self.state_keys):], dtype=np.float32)
            if g.size >= self.gripper_dim:
                self._state["state.gripper"] = g[: self.gripper_dim].reshape(1, 1, -1)

    def _on_language(self, msg: String):
        self.language = msg.data

    def _tick(self):
        if self._image is None or len(self._state) < len(self.state_keys):
            return
        obs = dict(self._state)
        obs["video.image"] = self._image
        obs["video.wrist_image"] = self._image  # placeholder until a wrist cam publishes
        obs["annotation.human.action.task_description"] = [self.language]

        req = {"endpoint": "get_action", "data": {"observation": obs}}
        t0 = time.perf_counter()
        try:
            self.socket.send(msgpack.dumps(req, default=mnp.encode))
            r = msgpack.loads(self.socket.recv(), raw=False)
        except Exception as e:
            self.get_logger().warn(f"policy call failed: {e}", throttle_duration_sec=5.0)
            return
        dt_ms = (time.perf_counter() - t0) * 1000.0

        action, _info = r if isinstance(r, list) and len(r) == 2 else (None, None)
        if action is None:
            return
        chunk = []
        for k in ("x", "y", "z", "roll", "pitch", "yaw", "gripper"):
            v = action.get(f"action.{k}")
            if v is None:
                continue
            arr = np.asarray(mnp.decode(v) if isinstance(v, (bytes, dict)) else v)
            chunk.append(arr.ravel())  # (16,) per key → subscriber slices per step
        m = Float32MultiArray()
        m.data = np.concatenate(chunk).astype(float).tolist()
        self.action_pub.publish(m)

        lat = Float32MultiArray()
        lat.data = [float(dt_ms)]
        self.latency_pub.publish(lat)
        self._n_calls += 1
        if self._n_calls % 50 == 0:
            self.get_logger().info(f"{self._n_calls} policy calls, last {dt_ms:.1f} ms")


def cv2_resize(img, size):
    import cv2

    return cv2.resize(img, (size[1], size[0]))


def main(args=None):
    rclpy.init(args=args)
    node = Gr00tRosBridge()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.socket.close()
        node.ctx.term()
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
