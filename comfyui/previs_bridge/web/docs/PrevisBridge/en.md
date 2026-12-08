# Previs Bridge

Provides the reference images that the 3D editor **Previs Studio** last sent to ComfyUI – a single image or an image sequence in frame order. No export and no re-import of files: in the editor's export dialog choose the target **ComfyUI** and send, then run the workflow here.

## Inputs

- **kanal** (channel) – the channel the editor sends to (default `standard`). Several channels keep several scenes or projects apart.
- **stand** (revision) – `aktuell` uses the most recently sent revision. A number such as `000012` keeps a specific revision.
- **maske** (mask layer) – name of the mask layer for the `mask` output. Empty: the first layer of the revision.
- **kamera** (camera) – the camera if a revision contains several: its name, its folder or its running number (`1`, `2`, …, in scene-tree order). Empty: the first camera. One node outputs the images of one camera – for several cameras in the same workflow add one node per camera; they use the same revision.

## Outputs

| Output | Type | Content |
| - | - | - |
| `rgb` | IMAGE | RGB images of the scene |
| `depth` | IMAGE | Depth images (16-bit files keep their full precision) |
| `pose` | IMAGE | Pose images in the OpenPose colour scheme |
| `mask` | MASK | Mask of the chosen layer, white = object |
| `normal` | IMAGE | Normal images |
| `object_id` | IMAGE | Object IDs, one colour per object |
| `contour` | IMAGE | Contours from the 3D geometry |
| `lineart` | IMAGE | Line art from the 3D geometry |
| `canny` | IMAGE | Canny edges of the RGB image |
| `fps` | FLOAT | Frame rate of the sequence |
| `frame_count` | INT | Number of frames |
| `width`, `height` | INT | Image size in pixels |
| `info` | STRING | Short description of the loaded revision |

Image outputs have the shape `[frames, height, width, 3]`, the mask `[frames, height, width]`. Only connected outputs are loaded. If an output is connected whose pass is not part of the revision, the error message names the pass to enable in the editor.

## Connecting

- **ControlNet:** `depth`, `pose`, `canny`, `lineart` or `normal` to the `image` input of "Apply ControlNet".
- **Video models:** an image sequence to the model's control input (for example `control_video` of "WanVaceToVideo"), `frame_count` to its length, `width` and `height` to the image size.
- **Saving video:** images to "Create Video", `fps` to its `fps` input.
- **Masks:** `mask` to any MASK input; "Convert Mask to Image" turns it into an image.

## One revision per run

When a workflow is queued, every Previs Bridge node is pinned to the revision that is current at that moment. If the editor sends a new revision in the meantime, the running execution keeps its own; the new one applies from the next queueing. If there is no new revision, ComfyUI keeps using the images already loaded.

The button **Verbindung prüfen** (check connection) shows which revision the channel holds and at which address the editor reaches the bridge server.
