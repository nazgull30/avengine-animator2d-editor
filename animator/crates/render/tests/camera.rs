//! CPU camera tests: fixed axes, framing, project/unproject round trips, zoom,
//! pan, mirroring, pixel ratio and invalid input.

use std::f64::consts::FRAC_PI_2;

use avengine_animator_render::{
    ATTACHMENT_X_AXIS, ATTACHMENT_Y_AXIS, AttachmentAxes, Camera, CameraError, Presentation,
    VIEWPORT_X_AXIS, VIEWPORT_Y_AXIS, Viewport, WORLD_X_AXIS, WORLD_Y_AXIS,
};
use avengine_animator_runtime::Affine2;
use avengine_animator_schema::{Pivot, Transform2d, Vec2};

const TOLERANCE: f64 = 1e-9;

fn assert_close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= TOLERANCE,
        "expected {expected}, got {actual}"
    );
}

fn assert_point(actual: [f64; 2], expected: [f64; 2]) {
    assert_close(actual[0], expected[0]);
    assert_close(actual[1], expected[1]);
}

fn viewport(width: f64, height: f64, pixel_ratio: f64) -> Viewport {
    Viewport::new(width, height, pixel_ratio).expect("valid viewport")
}

fn camera(origin: Vec2, pivot: [f64; 2], zoom: f64) -> Camera {
    Camera::new(viewport(800.0, 600.0, 1.0), origin, pivot, zoom).expect("valid camera")
}

#[test]
fn declared_axes_match_document_and_viewport_spaces() {
    assert_eq!(WORLD_X_AXIS, Vec2::new(1.0, 0.0));
    assert_eq!(WORLD_Y_AXIS, Vec2::new(0.0, 1.0));
    assert_eq!(ATTACHMENT_X_AXIS, WORLD_X_AXIS);
    assert_eq!(ATTACHMENT_Y_AXIS, WORLD_Y_AXIS);
    assert_eq!(VIEWPORT_X_AXIS, [1.0, 0.0]);
    assert_eq!(VIEWPORT_Y_AXIS, [0.0, 1.0]);
}

#[test]
fn default_camera_maps_world_origin_to_pivot_and_y_up_to_down() {
    let camera = camera(Vec2::ZERO, [0.5, 0.5], 2.0);
    assert_point(camera.pivot_px(), [400.0, 300.0]);
    assert_point(
        camera.project(camera.origin()).expect("origin"),
        [400.0, 300.0],
    );
    assert_point(
        camera.project(Vec2::new(10.0, 5.0)).expect("point"),
        [420.0, 290.0],
    );
    assert_point(
        camera.project(Vec2::new(-10.0, -5.0)).expect("point"),
        [380.0, 310.0],
    );
    assert_eq!(camera.world_axes_to_viewport(), ([1.0, 0.0], [0.0, -1.0]));
}

#[test]
fn framing_fits_a_non_square_box_on_the_tighter_axis() {
    let camera = Camera::framed(
        Vec2::new(-100.0, -50.0),
        Vec2::new(100.0, 50.0),
        viewport(800.0, 600.0, 1.0),
    )
    .expect("framed");
    assert!(camera.zoom() > 0.0);
    assert_close(camera.zoom(), 4.0);
    assert_eq!(camera.pivot(), [0.5, 0.5]);
    assert_eq!(camera.origin(), Vec2::ZERO);
    assert_point(
        camera.project(Vec2::new(100.0, 50.0)).expect("max"),
        [800.0, 100.0],
    );
    assert_point(
        camera.project(Vec2::new(-100.0, -50.0)).expect("min"),
        [0.0, 500.0],
    );
}

#[test]
fn framing_letterboxes_a_tall_box_in_a_wide_viewport() {
    let camera = Camera::framed(
        Vec2::new(-25.0, -50.0),
        Vec2::new(25.0, 50.0),
        viewport(800.0, 600.0, 1.0),
    )
    .expect("framed");
    assert_close(camera.zoom(), 6.0);
    assert_point(
        camera.project(Vec2::new(25.0, 50.0)).expect("max"),
        [550.0, 0.0],
    );
    assert_point(
        camera.project(Vec2::new(-25.0, -50.0)).expect("min"),
        [250.0, 600.0],
    );
    let [width, height] = camera.viewport().framebuffer_size();
    for corner in [
        Vec2::new(-25.0, -50.0),
        Vec2::new(25.0, 50.0),
        Vec2::new(-25.0, 50.0),
        Vec2::new(25.0, -50.0),
    ] {
        let point = camera.project(corner).expect("corner");
        assert!((0.0..=width).contains(&point[0]));
        assert!((0.0..=height).contains(&point[1]));
    }
}

#[test]
fn project_and_unproject_round_trip_across_ratios_and_mirrors() {
    let viewports = [
        viewport(800.0, 600.0, 1.0),
        viewport(1280.0, 720.0, 1.5),
        viewport(1024.0, 768.0, 2.625),
        viewport(320.0, 900.0, 1.0),
    ];
    let points = [
        Vec2::ZERO,
        Vec2::new(12.5, -7.25),
        Vec2::new(-300.0, 250.0),
        Vec2::new(0.001, 0.002),
    ];
    for viewport in viewports {
        for (mirror_x, mirror_y) in [(false, false), (true, false), (false, true), (true, true)] {
            let camera = Camera::new(viewport, Vec2::new(3.0, -4.0), [0.25, 0.75], 7.0)
                .expect("camera")
                .with_mirroring(mirror_x, mirror_y);
            for point in points {
                let pixel = camera.project(point).expect("project");
                let round_trip = camera.unproject(pixel).expect("unproject");
                assert_close(round_trip.x, point.x);
                assert_close(round_trip.y, point.y);
            }
        }
    }
}

#[test]
fn non_unit_pixel_ratio_scales_the_physical_framebuffer() {
    let camera =
        Camera::new(viewport(400.0, 300.0, 2.0), Vec2::ZERO, [0.5, 0.5], 4.0).expect("camera");
    assert_eq!(camera.viewport().framebuffer_size(), [800.0, 600.0]);
    assert_point(camera.pivot_px(), [400.0, 300.0]);
    assert_point(
        camera.project(Vec2::new(10.0, 5.0)).expect("point"),
        [480.0, 260.0],
    );
    assert_point(
        camera.project(Vec2::new(50.0, 25.0)).expect("point"),
        [800.0, 100.0],
    );
    // The same logical framing at ratio 1 covers half the physical pixels.
    let logical =
        Camera::new(viewport(400.0, 300.0, 1.0), Vec2::ZERO, [0.5, 0.5], 4.0).expect("camera");
    assert_point(
        logical.project(Vec2::new(50.0, 25.0)).expect("point"),
        [400.0, 50.0],
    );
}

#[test]
fn mirroring_flips_each_axis_independently() {
    let plain = camera(Vec2::ZERO, [0.5, 0.5], 2.0);
    let point = Vec2::new(10.0, 5.0);
    assert_point(plain.project(point).expect("plain"), [420.0, 290.0]);

    let mirror_x = plain.with_mirroring(true, false);
    assert_point(mirror_x.project(point).expect("x"), [380.0, 290.0]);
    assert_eq!(
        mirror_x.world_axes_to_viewport(),
        ([-1.0, 0.0], [0.0, -1.0])
    );

    let mirror_y = plain.with_mirroring(false, true);
    assert_point(mirror_y.project(point).expect("y"), [420.0, 310.0]);
    assert_eq!(mirror_y.world_axes_to_viewport(), ([1.0, 0.0], [0.0, 1.0]));

    let both = plain.with_mirroring(true, true);
    assert_point(both.project(point).expect("both"), [380.0, 310.0]);
    assert_eq!(both.world_axes_to_viewport(), ([-1.0, 0.0], [0.0, 1.0]));

    // A mirrored camera is the plain camera over the mirrored world point.
    assert_point(
        mirror_x.project(point).expect("x"),
        plain
            .project(Vec2::new(-point.x, point.y))
            .expect("mirrored"),
    );
    assert_point(
        mirror_y.project(point).expect("y"),
        plain
            .project(Vec2::new(point.x, -point.y))
            .expect("mirrored"),
    );
    assert_point(
        both.project(point).expect("both"),
        plain
            .project(Vec2::new(-point.x, -point.y))
            .expect("mirrored"),
    );
}

#[test]
fn zoom_about_an_anchor_keeps_that_world_point_fixed() {
    let camera = camera(Vec2::ZERO, [0.5, 0.5], 2.0);
    let anchor = [700.0, 100.0];
    let world = camera.unproject(anchor).expect("world");
    assert_point([world.x, world.y], [150.0, 100.0]);

    let zoomed = camera.zoom_about(anchor, 2.0).expect("zoomed");
    assert_close(zoomed.zoom(), 4.0);
    assert_point(zoomed.project(world).expect("fixed"), anchor);
    assert_point(
        zoomed.project(zoomed.origin()).expect("origin"),
        [400.0, 300.0],
    );

    let zoomed_out = camera.zoomed(0.5).expect("zoomed");
    assert_close(zoomed_out.zoom(), 1.0);
    assert_point(
        zoomed_out.project(camera.origin()).expect("origin"),
        [400.0, 300.0],
    );
}

#[test]
fn pan_moves_the_projected_origin_by_the_pixel_delta() {
    let camera = camera(Vec2::new(5.0, -5.0), [0.5, 0.5], 2.0);
    let panned = camera.panned([40.0, -20.0]).expect("panned");
    assert_point(
        panned.project(camera.origin()).expect("origin"),
        [440.0, 280.0],
    );
    assert_close(panned.zoom(), camera.zoom());
    assert_eq!(panned.pivot(), camera.pivot());

    let mirrored = camera.with_mirroring(true, false);
    let panned_mirror = mirrored.panned([40.0, -20.0]).expect("panned");
    assert_point(
        panned_mirror.project(camera.origin()).expect("origin"),
        [440.0, 280.0],
    );
}

#[test]
fn unmirrored_camera_presents_the_same_projection() {
    let camera = Camera::new(
        viewport(800.0, 600.0, 1.0),
        Vec2::new(10.0, -5.0),
        [0.25, 0.75],
        3.0,
    )
    .expect("camera");
    let presentation = camera.presentation();
    for world in [
        Vec2::ZERO,
        Vec2::new(10.0, -5.0),
        Vec2::new(-40.0, 30.0),
        Vec2::new(2.5, 7.5),
    ] {
        let projected = camera.project(world).expect("project");
        let presented = presentation.to_pixels(world);
        assert!((projected[0] as f32 - presented[0]).abs() < 1e-3);
        assert!((projected[1] as f32 - presented[1]).abs() < 1e-3);
    }
    assert_eq!(presentation.frame_height, 600.0);
}

#[test]
fn presentation_carries_per_axis_mirroring() {
    let base = Camera::new(
        viewport(800.0, 600.0, 1.5),
        Vec2::new(10.0, -5.0),
        [0.25, 0.75],
        3.0,
    )
    .expect("camera");
    let samples = [
        Vec2::ZERO,
        Vec2::new(10.0, -5.0),
        Vec2::new(-40.0, 30.0),
        Vec2::new(2.5, 7.5),
    ];
    for (mirror_x, mirror_y) in [(false, false), (true, false), (false, true), (true, true)] {
        let camera = base.with_mirroring(mirror_x, mirror_y);
        let presentation = camera.presentation();
        assert_eq!(presentation.mirror_x(), mirror_x);
        assert_eq!(presentation.mirror_y(), mirror_y);
        for world in samples {
            let projected = camera.project(world).expect("project");
            let presented = presentation.to_pixels(world);
            assert!(
                (projected[0] as f32 - presented[0]).abs() < 1e-3
                    && (projected[1] as f32 - presented[1]).abs() < 1e-3,
                "mirror ({mirror_x}, {mirror_y}) drifted at {world:?}"
            );
            let round_trip = presentation.to_document(presented).expect("invertible");
            assert!((round_trip.x - world.x).abs() < 1e-3);
            assert!((round_trip.y - world.y).abs() < 1e-3);
        }
        let pivot = camera.project(camera.origin()).expect("origin");
        assert_point(pivot, camera.pivot_px());
    }
}

#[test]
fn attachment_axes_follow_the_bone_and_pivot_rotation() {
    let bone_world = Affine2::from_transform(Transform2d {
        translation: Vec2::new(10.0, 20.0),
        rotation_rad: FRAC_PI_2,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    });
    let axes = AttachmentAxes::from_bone(
        bone_world,
        Pivot {
            offset: Vec2::new(5.0, 0.0),
            rotation_rad: 0.0,
        },
    )
    .expect("axes");
    assert_point([axes.origin().x, axes.origin().y], [10.0, 25.0]);
    assert_point(axes.x_axis(), [0.0, 1.0]);
    assert_point(axes.y_axis(), [-1.0, 0.0]);

    let with_pivot_rotation = AttachmentAxes::from_bone(
        bone_world,
        Pivot {
            offset: Vec2::new(5.0, 0.0),
            rotation_rad: FRAC_PI_2,
        },
    )
    .expect("axes");
    assert_point(with_pivot_rotation.x_axis(), [-1.0, 0.0]);
    assert_point(with_pivot_rotation.y_axis(), [0.0, -1.0]);
}

#[test]
fn attachment_projection_uses_the_resolved_world_matrix() {
    let bone_world = Affine2::from_transform(Transform2d {
        translation: Vec2::new(10.0, 20.0),
        rotation_rad: FRAC_PI_2,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    });
    let axes = AttachmentAxes::from_bone(
        bone_world,
        Pivot {
            offset: Vec2::new(5.0, 0.0),
            rotation_rad: 0.0,
        },
    )
    .expect("axes");
    let camera =
        Camera::new(viewport(100.0, 100.0, 1.0), Vec2::ZERO, [0.5, 0.5], 1.0).expect("camera");
    let local = Vec2::new(1.0, 0.0);
    let projected = camera.project_attachment(axes, local).expect("projected");
    assert_point(projected, [60.0, 24.0]);
    assert_point(
        projected,
        camera
            .project(axes.to_document().transform_point(local))
            .expect("direct"),
    );
}

#[test]
fn invalid_viewport_inputs_are_rejected() {
    assert_eq!(
        Viewport::new(0.0, 600.0, 1.0),
        Err(CameraError::EmptyViewport)
    );
    assert_eq!(
        Viewport::new(800.0, -1.0, 1.0),
        Err(CameraError::EmptyViewport)
    );
    assert_eq!(
        Viewport::new(f64::NAN, 600.0, 1.0),
        Err(CameraError::NonFiniteViewport)
    );
    assert_eq!(
        Viewport::new(800.0, f64::INFINITY, 1.0),
        Err(CameraError::NonFiniteViewport)
    );
    assert_eq!(
        Viewport::new(800.0, 600.0, 0.0),
        Err(CameraError::NonPositivePixelRatio)
    );
    assert_eq!(
        Viewport::new(800.0, 600.0, f64::NAN),
        Err(CameraError::NonFinitePixelRatio)
    );
    assert_eq!(Viewport::unit().framebuffer_size(), [1.0, 1.0]);
}

#[test]
fn invalid_camera_inputs_are_rejected() {
    let viewport = viewport(800.0, 600.0, 1.0);
    assert_eq!(
        Camera::new(viewport, Vec2::new(f64::NAN, 0.0), [0.5, 0.5], 1.0),
        Err(CameraError::NonFiniteOrigin)
    );
    assert_eq!(
        Camera::new(viewport, Vec2::ZERO, [f64::NAN, 0.5], 1.0),
        Err(CameraError::NonFinitePivot)
    );
    assert_eq!(
        Camera::new(viewport, Vec2::ZERO, [1.5, 0.5], 1.0),
        Err(CameraError::PivotOutOfRange)
    );
    assert_eq!(
        Camera::new(viewport, Vec2::ZERO, [0.5, -0.1], 1.0),
        Err(CameraError::PivotOutOfRange)
    );
    assert_eq!(
        Camera::new(viewport, Vec2::ZERO, [0.5, 0.5], f64::NAN),
        Err(CameraError::NonFiniteZoom)
    );
    assert_eq!(
        Camera::new(viewport, Vec2::ZERO, [0.5, 0.5], 0.0),
        Err(CameraError::NonPositiveZoom)
    );
    assert_eq!(
        Camera::new(viewport, Vec2::ZERO, [0.5, 0.5], -2.0),
        Err(CameraError::NonPositiveZoom)
    );
}

#[test]
fn invalid_framing_zoom_and_pan_inputs_are_rejected() {
    let viewport = viewport(800.0, 600.0, 1.0);
    assert_eq!(
        Camera::framed(Vec2::ZERO, Vec2::ZERO, viewport).err(),
        Some(CameraError::InvalidBounds)
    );
    assert_eq!(
        Camera::framed(Vec2::new(1.0, 0.0), Vec2::ZERO, viewport).err(),
        Some(CameraError::InvalidBounds)
    );
    assert_eq!(
        Camera::framed(Vec2::new(f64::NAN, 0.0), Vec2::new(1.0, 1.0), viewport).err(),
        Some(CameraError::InvalidBounds)
    );

    let camera = Camera::new(viewport, Vec2::ZERO, [0.5, 0.5], 1.0).expect("camera");
    assert_eq!(
        camera.zoomed(0.0).err(),
        Some(CameraError::InvalidZoomFactor)
    );
    assert_eq!(
        camera.zoomed(f64::NAN).err(),
        Some(CameraError::InvalidZoomFactor)
    );
    assert_eq!(
        camera.zoomed(f64::INFINITY).err(),
        Some(CameraError::InvalidZoomFactor)
    );
    let zoomed_in = Camera::new(viewport, Vec2::ZERO, [0.5, 0.5], 2.0).expect("camera");
    assert_eq!(
        zoomed_in.zoomed(f64::MAX).err(),
        Some(CameraError::InvalidZoomFactor)
    );
    assert_eq!(
        camera.zoom_about([f64::NAN, 0.0], 2.0).err(),
        Some(CameraError::NonFiniteAnchor)
    );
    assert_eq!(
        camera.panned([f64::NAN, 0.0]).err(),
        Some(CameraError::NonFinitePan)
    );
    assert_eq!(
        camera.panned([f64::INFINITY, 0.0]).err(),
        Some(CameraError::NonFinitePan)
    );
}

#[test]
fn non_finite_points_never_return_nan() {
    let camera = camera(Vec2::ZERO, [0.5, 0.5], 1.0);
    assert_eq!(camera.project(Vec2::new(f64::NAN, 0.0)), None);
    assert_eq!(camera.project_f32(Vec2::new(0.0, f64::INFINITY)), None);
    assert_eq!(camera.unproject([f64::NAN, 0.0]), None);
    assert_eq!(camera.unproject([0.0, f64::INFINITY]), None);
    assert_eq!(camera.direction_to_viewport(Vec2::ZERO), None);
    assert_eq!(camera.direction_to_viewport(Vec2::new(f64::NAN, 0.0)), None);
}

#[test]
fn degenerate_attachment_axes_are_rejected() {
    let flat = Affine2::from_transform(Transform2d {
        translation: Vec2::ZERO,
        rotation_rad: 0.0,
        scale: Vec2::new(0.0, 1.0),
        shear: Vec2::ZERO,
    });
    assert_eq!(AttachmentAxes::from_bone(flat, Pivot::ZERO), None);
    let mut non_finite = Affine2::IDENTITY;
    non_finite.tx = f64::NAN;
    assert_eq!(AttachmentAxes::from_bone(non_finite, Pivot::ZERO), None);
    let mut non_finite_pivot = Pivot::ZERO;
    non_finite_pivot.offset.y = f64::NAN;
    assert_eq!(
        AttachmentAxes::from_bone(Affine2::IDENTITY, non_finite_pivot),
        None
    );
}

#[test]
fn presentation_rejects_a_non_finite_frame_source() {
    let camera = camera(Vec2::ZERO, [0.5, 0.5], 1.0);
    let presentation: Presentation = camera.presentation();
    assert!(presentation.is_finite());
}
