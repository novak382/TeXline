"""Compare isolated WebView test outputs from identical machines. No network."""
import argparse
import json
import statistics
from pathlib import Path
from PIL import Image, ImageChops, ImageStat
from verify_performance import compare

SCENES = ["replay/work/"+n+".png" for n in ("prompt","stream","compare","proof")]
SCENES += ["reader/report/"+p+"-"+n+".png" for p in ("editor","pdf")
           for n in ("idle","thumbs","matches","region")]


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def pixels(old, new):
    with Image.open(old) as x, Image.open(new) as y:
        if x.size != y.size:
            raise ValueError("Window geometry changed: "+old.name)
        diff = ImageChops.difference(x.convert("RGB"), y.convert("RGB"))
        largest = ImageChops.lighter(ImageChops.lighter(*diff.split()[:2]),diff.getchannel("B"))
        return dict(size=x.size, mean=max(ImageStat.Stat(diff).mean),
                    fraction=sum(largest.histogram()[17:])/(x.width*x.height))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old",type=Path)
    parser.add_argument("new",type=Path)
    parser.add_argument("out",type=Path)
    args=parser.parse_args()
    errors=[]
    shots={}
    for frame in SCENES:
        m=pixels(args.old/frame,args.new/frame)
        shots[frame]=m
        if m["fraction"]>.01 or m["mean"]>1.0:
            errors.append("Visual review required: "+frame)
    old,new=([load(p) for p in sorted((d/"perf").glob("*/performance.json"))]
             for d in (args.old,args.new))
    if not old or len(old)!=len(new):
        errors.append("Missing paired performance samples")
    for i,(a,b) in enumerate(zip(old,new)):
        if not b["passed"]:
            errors.append("Failed candidate workload "+str(i))
        errors.extend(compare(b,a,25))
    times={}
    if len(old)>=3 and len(old)==len(new):
        for label,rows in (("baseline",old),("candidate",new)):
            times[label]=[r["details"]["compileMs"] for r in rows]
        if statistics.median(times["candidate"])>statistics.median(times["baseline"])*1.25:
            errors.append("Compile median regression")
    else:
        errors.append("At least three matching compile samples required")
    with args.out.open('x',encoding='utf8') as f:
        json.dump(dict(images=shots,compileMs=times,issues=errors),f,indent=2)
    if errors:
        raise SystemExit("\n".join(errors))
    print(len(shots),"image pairs and",len(old),"workload pairs passed")


if __name__=="__main__":
    main()
