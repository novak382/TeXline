# Paper Map and formula surfaces on Apple platforms

## Using the surface

In the Mac editor, or the connected iPad workspace, open Paper Map with ⌥⌘G. Pick a numbered display equation. Pinch out over the map to move from the overview to the local network and then to source. Pinch in over the bubble to return. The existing depth controls and keyboard navigation work without a trackpad.

An automatic move into source uses the existing quick preview if live preview is enabled and the equation is supported. This step does not launch TeX. Click the formula for typesetting with the project preamble. The source editor still owns the cursor and editing. A detached Mac map has no editor in its window and keeps its own selection. The iPhone PDF reader and Beamer slide previews use their existing paths.

Pinch slowly to scrub the depth underline. The selected surface and its wires move together. Reverse the gesture before releasing to explore the other direction. The overview and relations can replace each other during the gesture. Entering source, switching a chapter or moving the caret waits for release. Cancel or lose focus to return to the starting depth. Reduced motion keeps the final depth choice without the spring.

On Mac, hover over a resolved label, reference or citation. Hold ⌘ to expose explicit connections, click the text to hold it, double-click to jump, or press Escape to dismiss. A held preview also supports Return. The short list shows at most three incoming and three outgoing neighbours. Open the map for more. If the source scrolls away, the held card drops its line.

In the connected iPad workspace choose **Circle with Pencil** in the connection menu, then draw a closed loop with Pencil. Its centre determines the source position, map node or PDF point. PDF inspection needs a current, indexed build and working inverse SyncTeX. A tap with a finger or Escape cancels the tool. This is separate from PencilKit annotation.

In the iPad workspace's PDF reading mode, start on a page that fits the viewport. Pinch inward to about half the starting distance and release for the overview. Normal zoom remains active. The standalone offline PDF reader has no project graph.

For an older annotated PDF, compare the source page with an empty page in the new revision and confirm the copy. The pages must have matching crop and media boxes and rotation. This checks geometry only. Verify the text yourself, especially after reflow. The copy stays on the selected page and can be undone there. No ink moves automatically.

## How it works

- CodeMirror, source coordinates, graph evidence and layout stay in the shared editor. An Apple editor or map window opts into the private projection channel on its bundled main document.
- WebKit keeps the original DOM, accessibility labels, hit targets and the original KaTeX or compiled PDF glyphs. The active card's bounded WebKit snapshot supplies its foreground to SwiftUI. The material behind it samples the live view. No HTML, TeX, path on disk or article graph is needed in this channel.
- A single host in each active window uses SwiftUI glass on version 26 and a material fallback on older systems. Its overlay passes through pointer events. SwiftUI draws the map strokes with Canvas, or with Path views on Intel Macs. The underline and outgoing curve share a path, with control points translated together. The source rail tether remains in the editor. The existing native pinch recognizers drive the shared semantic levels.
- Selection changes reuse the host. Only the latest request can publish. There is one snapshot in flight and at most one pending replacement. A caret move at unchanged size sends a rectangle. Highlighting sends path indices. SwiftUI controls the animation cadence. Reduced motion disables the spring and web node travel.
- Input is limited to 128 visible strokes and 525,000 CSS square pixels. The native image limit is 2.5 million pixels. Timeouts, clipped or scrollable previews, unsupported paths and snapshot failures return ownership to WebKit. Closing the overlay releases observers, snapshots and the host after its exit transition.

## Verification

From the repository root, run `node apple/tools/test_paper_geometry.mjs` and `node apple/tools/test_paper_surface.mjs`. These check actual shared layouts and a deterministic bridge event loop. Neither measures display latency.

[Glass probe](../.github/workflows/glass.yml) uses a disposable WKWebView with a reversible red and blue test pattern. Compare the system captures to the WebKit snapshots. The selected patch must change in the expected colour direction under a fixed glass pane. This establishes live backdrop response. It cannot establish a physical refraction coefficient or panel refresh rate.

[Apple preview](../.github/workflows/apple.yml) builds the editor. The Paper-Mac artifact contains a composed window capture and the paper test log. Simulator-screens contains the iPad recording and stills when the simulator reached the checkpoints. Mac-screens also contains hidden WebKit captures from the older regression suite. Those omit native views. Always inspect the job conclusion and the individual checkpoint logs before relying on an artifact.

The CI fixtures are synthetic. Physical touch, trackpad inertia, ProMotion, real multitasking and long-session memory still need measurements on hardware.
