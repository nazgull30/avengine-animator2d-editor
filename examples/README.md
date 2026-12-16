# Orbit

Open the robot in Avengine Animator 2D using either option:

- **Project → Open Project folder**: choose the `orbit` folder containing `animator.ron`.
- **Project → Open Package**: choose `orbit.zip` without unpacking it.

In **Animate**, press **Play** to watch **Wave**. Pause, choose **Reach** from the clip menu above the timeline, then play again. To see the arm controls, select **Upper arm.R** in the hierarchy and turn on **Show skeleton**. The **Target** moves with **Wrist**; the fixed **Pole** guides the elbow.

## Change the start of Reach

1. Pause **Reach**, select **Wrist** in the hierarchy, and open **Graph**.
2. Select **Position X**, then click the first diamond at **0 s** (frame 0). Its outgoing cubic Bézier runs to **0.375 s** (frame 9 at 24 fps).
3. Under **Outgoing**, switch from **Ease In** to **Ease Out**. The curve is shared by X and Y. Replay from the first frame to see the wrist move sooner, or use **Undo** to restore the original timing.
