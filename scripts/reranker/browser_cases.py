"""Emit the same test pairs for the shipped browser pipeline."""
import json
import sys
from collections import defaultdict
from pairs import CALIBRATION, TEST, examples

groups = defaultdict(list)
split = "calibration" if "--calibration" in sys.argv else "test"
for query, post, match in examples(CALIBRATION if split == "calibration" else TEST):
    groups[query].append([post, "wanted" if match else "distraction"])
print(json.dumps([{"site": "x", "split": split, "rules": {
    "topics": [{"label": query, "hints": ""}], "noiseTopics": []}, "cases": cases}
    for query, cases in groups.items()], indent=2))
