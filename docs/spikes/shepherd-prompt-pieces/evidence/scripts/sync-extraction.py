# Copy changed Shepherd files into extractions/shepherd, applying ADAPTATIONS rewrites.
import json, pathlib, shutil, subprocess, sys
root = pathlib.Path.cwd()
ext = root / "extractions/shepherd"
ad = json.loads((ext / "ADAPTATIONS.json").read_text())
rewrites = [r for k, v in ad.items() if isinstance(v, list) for r in v if isinstance(r, dict) and "file" in r and "from" in r]
changed = subprocess.run(["git", "status", "--porcelain", "-uall"], capture_output=True, text=True).stdout.splitlines()
paths = [l[3:] for l in changed if not l[3:].startswith("extractions/")]
for m in ad["mappings"]:
    src, dst = m["from"], m["to"]
    for p in paths:
        if (src.endswith("/") and p.startswith(src)) or p == src:
            target = dst + p[len(src):] if src.endswith("/") else dst
            text = (root / p).read_bytes()
            for r in rewrites:
                if r["file"] == target:
                    s = text.decode()
                    n = s.count(r["from"])
                    if n != r.get("count", 1):
                        print(f"REWRITE MISMATCH {target}: found {n}", file=sys.stderr)
                    s = s.replace(r["from"], r["to"])
                    text = s.encode()
            out = ext / target
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(text)
            shutil.copymode(root / p, out)
            print("synced", target)
