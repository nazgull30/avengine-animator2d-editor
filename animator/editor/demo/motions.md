# Orbit motion library

Open [orbit-motions.json](orbit-motions.json) in the editor and select a clip. This standalone document keeps the [original rig and Wave](orbit.json) intact. The three new clips share a relaxed stance, so you can switch at their endpoints without a pose jump.

| Clip | Playback | Poses to scrub |
| --- | --- | --- |
| Wave (`wave`) | 2 s loop | Original stepped greeting at 24 fps. |
| Idle (`idle`) | 4 s loop | Two breaths with a delayed head tilt to each side. Compare 1.45 s and 2.72 s. |
| Jump (`jump`) | 2 s once | Wind up at 0.45 s, lift off at 0.57 s, float through 0.87 s and touch down at 1.17 s. The body absorbs the landing until 1.31 s, then settles. |
| Celebrate (`celebrate`) | 2.75 s once | Left and right fist pumps at 0.49 s and 1.10 s, then both hands high at 1.68 s. |

The new tracks use editable cubic Bézier keys. Try changing the head rotation timing to adjust follow-through. For a higher jump, raise the root translation key at 0.87 s. The feet are part of the shins: grounded shin translations counter the pelvis bounce in each thigh’s local space. Keep those three translation tracks synchronized when editing the bounce.
