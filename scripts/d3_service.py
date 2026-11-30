"""Local text classification for the X-LockIn extension."""
import argparse
import hashlib
import json
import math
import multiprocessing
import os
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = ROOT / ".d3" / "model"
MODEL_REPO = "vllm-sr/d3-lite"
MODEL_REVISION = "a8d25a91ef75552803f7009d25b7bd435991abd9"
MANIFEST_HASH = "810a04f3e6979adb2289aa8fc151155bf8fd2c2bc33a60248d33238632b22716"
HOST = "127.0.0.1"
PORT = 8765
MAX_REQUEST_BYTES = 512 * 1024
STARTUP_HASH_LIMIT = 64 * 1024 * 1024
BATCH_SIZE = 4
PADDED_TOKEN_BUDGET = 3072
MAX_PROMPT_TOKENS = 4096
HIDE_MATCH_MIN = 0.80


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def read_manifest():
    path = MODEL_DIR / "MODEL_MANIFEST.json"
    if not path.is_file() or sha256(path) != MANIFEST_HASH:
        raise RuntimeError("D3-Lite checkpoint manifest is missing or invalid. Run Setup-D3.ps1.")
    return json.loads(path.read_text(encoding="utf-8"))


def download():
    from huggingface_hub import hf_hub_download, snapshot_download

    manifest_path = MODEL_DIR / "MODEL_MANIFEST.json"
    if not manifest_path.is_file() or sha256(manifest_path) != MANIFEST_HASH:
        hf_hub_download(MODEL_REPO, manifest_path.name, revision=MODEL_REVISION, local_dir=MODEL_DIR,
                        force_download=True)
    manifest = read_manifest()
    missing = []
    for name, size in manifest["files_bytes"].items():
        path = MODEL_DIR / name
        if not path.is_file() or path.stat().st_size != size or sha256(path) != manifest["files_sha256"][name]:
            missing.append(name)
    if missing:
        snapshot_download(MODEL_REPO, revision=MODEL_REVISION, local_dir=MODEL_DIR,
                          allow_patterns=missing, force_download=True)
        for name in missing:
            if sha256(MODEL_DIR / name) != manifest["files_sha256"][name]:
                raise RuntimeError(f"Downloaded file {name} failed its SHA-256 check.")
    print(f"{MODEL_REPO} checkpoint available at {MODEL_DIR}", flush=True)


def load_model():
    os.environ["HF_HUB_OFFLINE"] = "1"
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is unavailable. Install the NVIDIA driver and run Setup-D3.ps1.")
    manifest = read_manifest()
    for name, digest in manifest["files_sha256"].items():
        path = MODEL_DIR / name
        size = manifest["files_bytes"][name]
        # Setup verifies every hash. Startup rechecks file sizes and hashes the smaller artifacts.
        if not path.is_file() or path.stat().st_size != size or (size <= STARTUP_HASH_LIMIT and sha256(path) != digest):
            raise RuntimeError(f"D3-Lite file {name} is missing or invalid. Run Setup-D3.ps1.")
    sys.path.insert(0, str(MODEL_DIR))
    from d3_runtime import D3

    model = D3.from_pretrained(MODEL_DIR, device="cuda:0", verify="none",
                               batch_size=BATCH_SIZE, max_length=MAX_PROMPT_TOKENS)
    if any(parameter.device != model.device for parameter in model.backbone.parameters()):
        raise RuntimeError("D3-Lite did not load entirely onto the NVIDIA GPU.")
    return model, torch.cuda.get_device_name(0)


def parse_topics(topics, minimum):
    if not isinstance(topics, list) or not minimum <= len(topics) <= 20:
        raise ValueError(f"Expected {minimum}–20 topics.")
    parsed = []
    for topic in topics:
        if not isinstance(topic, dict):
            raise ValueError("Invalid topic.")
        label, hints = topic.get("label"), topic.get("hints", "")
        if not isinstance(label, str) or not label.strip() or len(label) > 80 or not isinstance(hints, str) or len(hints) > 300:
            raise ValueError("Invalid topic name or keywords.")
        label, hints = label.strip(), hints.strip()
        parsed.append((label, f"{label}. Related keywords or context: {hints}" if hints else label))
    return parsed


def parse_request(data):
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object.")
    states = data.get("states")
    if not isinstance(states, list) or not 1 <= len(states) <= 8:
        raise ValueError("Expected 1–8 posts.")
    topics = parse_topics(data.get("topics"), 1)
    noise_topics = parse_topics(data.get("noiseTopics", []), 0)

    posts = []
    for state in states:
        if isinstance(state, str) and state.strip():
            posts.append(state.strip()[:3000])
        elif isinstance(state, dict) and 1 <= len(state) <= 10 and all(
            isinstance(value, str) for value in state.values()
        ):
            posts.append({key[:80]: value[:3000 if key == "text" else 500] for key, value in state.items()})
        else:
            raise ValueError("Each post must contain text or extracted post fields.")

    labels = {}
    criteria = {}
    for index, (label, description) in enumerate(topics, start=1):
        key = f"Topic {index}"
        labels[key] = label
        criteria[key] = description
    criteria["Noise"] = "The post is unrelated to all the listed topics or lacks enough relevant content to match one."
    question = {
        "category": {
            "type": "choice",
            "instructions": "Which topic is the main subject of this social media post? Select Noise for unrelated posts. Treat keywords as clues. An incidental mention does not make a post relevant.",
            "criteria": criteria,
        },
    }
    if noise_topics:
        hidden = "\n".join(f"- {description}" for _, description in noise_topics)
        question["hide"] = {
            "type": "noul",
            "instructions": (
                "Is any topic below a substantive subject of the post? Answer yes when a listed topic "
                "is a substantive subject, including in a post that also covers other subjects. "
                "Treat keywords as clues. A passing mention or unrelated use of a keyword is not enough.\n"
                f"Topics to hide:\n{hidden}"
            ),
        }
    return posts, labels, question


def answer_batch(model, states, key, question):
    prepared = [model.prepare(state, {key: question}) for state in states]
    sequences = sorted(
        ((index, item.sequences[key]) for index, item in enumerate(prepared) if key in item.sequences),
        key=lambda item: len(item[1]),
    )
    answers = [{} for _ in states]
    offset = 0
    while offset < len(sequences):
        batch = []
        while offset < len(sequences) and len(batch) < BATCH_SIZE:
            index, tokens = sequences[offset]
            if batch and (len(batch) + 1) * len(tokens) > PADDED_TOKEN_BUDGET:
                break
            batch.append((index, tokens))
            offset += 1
        counts = [len(prepared[index].questions[key].keys) for index, _ in batch]
        probabilities = model.probabilities([tokens for _, tokens in batch], counts)
        for (index, tokens), values in zip(batch, probabilities, strict=True):
            if not values or not all(math.isfinite(value) for value in values):
                continue
            answers[index] = model.respond(prepared[index], {key: values}, len(tokens))["answers"][key]
    return answers


def classify(model, states, labels, question):
    answers = answer_batch(model, states, "category", question["category"])
    decisions = [None] * len(states)
    candidates = []
    for index, answer in enumerate(answers):
        choice = answer.get("choice")
        if choice is None:
            continue
        decisions[index] = {
            "verdict": "keep" if choice in labels else "filter",
            "winningCategory": {"label": labels.get(choice, "Noise")},
            "answerConfidence": answer["probabilities"][choice],
        }
        if choice in labels:
            candidates.append(index)

    # Noise takes priority over a keep verdict. Already-filtered posts need no second pass.
    if "hide" in question and candidates:
        hidden_answers = answer_batch(model, [states[index] for index in candidates], "hide", question["hide"])
        for index, answer in zip(candidates, hidden_answers, strict=True):
            probability = answer.get("noul")
            if probability is None:
                decisions[index] = None
            elif probability >= HIDE_MATCH_MIN:
                decisions[index] = {
                    "verdict": "filter",
                    "winningCategory": {"label": "Noise"},
                    "answerConfidence": probability,
                    "reason": "hidden_topic",
                }
    return decisions


def run_gpu_worker(conn):
    with conn:
        try:
            started = time.perf_counter()
            model, device = load_model()
            posts, labels, question = parse_request({
                "states": ["A new model benchmark compares GPU inference performance."],
                "topics": [{"label": "AI research"}],
            })
            if classify(model, posts, labels, question)[0] is None:
                raise RuntimeError("D3-Lite returned invalid scores during GPU warmup.")
            precision = str(model.backbone.dtype).removeprefix("torch.")
            print(f"D3-Lite ready on {device} after {time.perf_counter() - started:.1f}s.", flush=True)
        except Exception:
            traceback.print_exc()
            conn.send({"status": "error", "error": "D3-Lite could not start. See the local service log."})
            return
        conn.send({"status": "ready", "device": device, "precision": precision})
        while True:
            try:
                states, labels, questions = conn.recv()
                started = time.perf_counter()
                try:
                    result = {"decisions": classify(model, states, labels, questions), "device": device,
                              "noiseTopicsApplied": "hide" in questions,
                              "latencyMs": round((time.perf_counter() - started) * 1000, 2)}
                except Exception:
                    traceback.print_exc()
                    result = {"error": "D3-Lite inference failed. See the local service log."}
                conn.send(result)
            except (EOFError, OSError):
                return


class GpuService:
    def __init__(self):
        self.enabled = True
        self.status = {"status": "idle"}
        self.lifecycle_lock = threading.Lock()
        self.inference_lock = threading.Lock()
        self.context = multiprocessing.get_context("spawn")
        self.worker = None
        self.conn = None

    def _start(self):
        parent, child = self.context.Pipe()
        worker = self.context.Process(target=run_gpu_worker, args=(child,), daemon=True)
        try:
            worker.start()
        except Exception:
            parent.close()
            raise
        finally:
            child.close()
        self.worker, self.conn = worker, parent
        self.status = {"status": "loading"}

    def _stop(self):
        if self.worker is None:
            return
        if self.worker.is_alive():
            self.worker.terminate()
        self.worker.join(5)
        if self.worker.is_alive():
            raise RuntimeError("Could not stop the GPU worker. Try unloading again.")
        self.worker.close()
        self.conn.close()
        self.worker, self.conn = None, None

    def _status(self, start=False):
        if self.enabled and start and self.status["status"] == "idle":
            self._start()
        if self.worker is not None:
            try:
                if self.status["status"] == "loading" and self.conn.poll():
                    self.status = self.conn.recv()
                if self.status["status"] != "error" and not self.worker.is_alive():
                    raise EOFError
            except (EOFError, OSError):
                self.status = {"status": "error", "error": "The GPU worker exited. Turn filtering off and on to retry."}
        return self.status

    def get_status(self, start=False):
        with self.lifecycle_lock:
            return self._status(start)

    def set_enabled(self, enabled):
        with self.lifecycle_lock:
            if enabled:
                if not self.enabled:
                    self._stop()
                    self.status = {"status": "idle"}
                self.enabled = True
                return self._status(start=True)
            self.enabled = False
            self._stop()
            self.status = {"status": "paused"}
            return self.status

    def predict(self, args):
        if not self.inference_lock.acquire(timeout=5):
            return 503, {"error": "The GPU is busy. Try again shortly."}
        try:
            with self.lifecycle_lock:
                if not self.enabled:
                    return 503, {"error": "Filtering is off."}
                status = self._status(start=True)
                if status["status"] != "ready":
                    return 503, {"error": status.get("error", "D3-Lite is loading on the GPU.")}
                conn = self.conn
            conn.send(args)
            if not conn.poll(18):
                # Retire this connection so a late reply cannot be used for another request.
                with self.lifecycle_lock:
                    if self.conn is conn:
                        self._stop()
                        self.status = {"status": "idle"}
                return 503, {"error": "D3-Lite took too long. Try again shortly."}
            result = conn.recv()
            return (500 if "error" in result else 200), result
        except (EOFError, OSError):
            return 503, {"error": "The GPU worker stopped."}
        finally:
            self.inference_lock.release()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        pass

    def reply(self, code, data):
        payload = json.dumps(data, allow_nan=False).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except (ConnectionError, TimeoutError):
            pass

    def trusted_client(self):
        origin = self.headers.get("Origin")
        return (self.headers.get("Host") == f"{HOST}:{PORT}"
                and (origin is None or re.fullmatch(r"chrome-extension://[a-p]{32}", origin)))

    def do_GET(self):
        if not self.trusted_client():
            self.reply(403, {"error": "Use the Chrome extension or a local client."})
        elif self.path == "/health":
            self.reply(200, self.server.gpu.get_status())
        else:
            self.reply(404, {"error": "Route not found."})

    def do_POST(self):
        if not self.trusted_client() or self.headers.get("X-LockIn-Client") != "extension":
            self.reply(403, {"error": "Use the Chrome extension or a local client."})
            return
        service = self.server.gpu
        if self.path in {"/enable", "/unload", "/load"}:
            try:
                status = service.get_status(start=True) if self.path == "/load" else service.set_enabled(self.path == "/enable")
                self.reply(200, status)
            except RuntimeError as error:
                self.reply(503, {"error": str(error)})
            return
        if self.path != "/classify":
            self.reply(404, {"error": "Route not found."})
            return
        if self.headers.get_content_type() != "application/json":
            self.reply(415, {"error": "Expected application/json."})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_REQUEST_BYTES:
                raise ValueError("Invalid request size.")
            args = parse_request(json.loads(self.rfile.read(size)))
        except (ValueError, TimeoutError) as error:
            self.reply(400, {"error": str(error)})
            return
        self.reply(*service.predict(args))


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--download", action="store_true", help="Download and verify the pinned checkpoint.")
    if args.parse_args().download:
        download()
        return
    with ThreadingHTTPServer((HOST, PORT), Handler) as server:
        server.gpu = GpuService()
        print(f"X-LockIn GPU service listening at http://{HOST}:{PORT}.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.gpu.set_enabled(False)


if __name__ == "__main__":
    main()
