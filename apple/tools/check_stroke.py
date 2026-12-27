"""Measure effective line weight across a real compositor capture, in CSS px."""
import json
from pathlib import Path
import statistics
import sys
from PIL import Image


def check(image, geometry):
    start, y, rim, w, h = geometry
    sx, sy = image.width / w, image.height / h
    assert abs(sx - sy) < .02 and 23 < rim - start < 34, geometry

    def column(x):
        # Sum fractional blue coverage. Threshold the low-chroma neutral rim.
        mass = 0.
        for j in range(round((y-14)*sy),round((y+14)*sy)):
            r, g, b = image.getpixel((x,j))
            if b-r >= 25:
                mass += (b-r) / 198
        return mass / sy

    def weight(left,right):
        return statistics.median(column(x) for x in range(round(left*sx),round(right*sx)))

    inner = weight(start+3,start+11)
    outer = weight(rim+3,rim+10)
    smallest = min(column(x) for x in range(round((start+2)*sx),round((rim+9)*sx)))
    print(f"Line inside {inner:.3f} outside {outer:.3f} minimum {smallest:.3f}")
    assert smallest > .8, 'gap near the glass edge'
    assert 1.16 < inner < 1.75 and 1.16 < outer < 1.84 and abs(inner-outer) < .32, 'line weight changed at the glass edge'


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    for prefix in ['', '137-']:
        metrics = json.loads((folder / (prefix+'line.json')).read_text())
        with Image.open(folder / (prefix+'Paper-Relations.png')) as frame:
            rgb = frame.convert('RGB')
            check(rgb, metrics)
            if prefix:
                boxes = json.loads((folder / 'matrix.json').read_text())
                sx, sy = frame.width / metrics[-2], frame.height / metrics[-1]
                assert len(boxes)==16
                for i,(x,y,w,h) in enumerate(boxes):
                    crop = rgb.crop((round(sx*x),round(sy*y),round(sx*(x+w)),round(sy*(y+h))))
                    assert sum(max(px)<190 for px in crop.getdata()) >= 4*sx*sy, f'missing matrix digit {i}'
                print('PASS ink in all sixteen matrix cells')
