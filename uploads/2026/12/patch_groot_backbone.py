import json, glob, os

# Patch any remaining Cosmos-Reason2-2B references and add model_name to processor_kwargs
for pattern in [
    "/root/.cache/huggingface/hub/models--nvidia--GR00T-N1.7-3B/snapshots/*",
    "/root/.cache/huggingface/hub/models--nvidia--GR00T-N1.7-SimplerEnv-Fractal/snapshots/*",
]:
    for snap in glob.glob(pattern):
        for f in glob.glob(os.path.join(snap, "**", "*.json"), recursive=True):
            if f.endswith(".bak"):
                continue
            try:
                txt = open(f).read()
            except Exception:
                continue
            if "Cosmos-Reason2-2B" in txt:
                open(f, "w").write(txt.replace("nvidia/Cosmos-Reason2-2B", "Qwen/Qwen3-VL-2B-Instruct"))
                print("patched text:", os.path.relpath(f, snap))
            if f.endswith("processor_config.json"):
                try:
                    c = json.load(open(f))
                    kw = c.setdefault("processor_kwargs", {})
                    if kw.get("model_name") == "nvidia/Cosmos-Reason2-2B" or "model_name" not in kw:
                        kw["model_name"] = "Qwen/Qwen3-VL-2B-Instruct"
                        json.dump(c, open(f, "w"), indent=2)
                        print("patched kw:", os.path.relpath(f, snap))
                except Exception as e:
                    print("ERR", f, e)

# also YAML files
for snap in glob.glob("/root/.cache/huggingface/hub/models--nvidia--GR00T-N1.7*/snapshots/*"):
    for f in glob.glob(os.path.join(snap, "**", "*.yaml"), recursive=True):
        txt = open(f).read()
        if "Cosmos-Reason2-2B" in txt:
            open(f, "w").write(txt.replace("nvidia/Cosmos-Reason2-2B", "Qwen/Qwen3-VL-2B-Instruct"))
            print("patched yaml:", os.path.relpath(f, snap))
print("done")
