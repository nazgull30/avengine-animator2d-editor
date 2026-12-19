const n=`(
    schema_version: 2,
    name: "Orbit",
    units: (
        pixels_per_unit: 1.0,
    ),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "pelvis",
                name: "Pelvis",
                parent: Some("root"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 117.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: 117.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "chest",
                name: "Chest",
                parent: Some("pelvis"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(81.0),
            ),
            (
                id: "head",
                name: "Head",
                parent: Some("chest"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 82.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: 82.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(46.0),
            ),
            (
                id: "upper_arm.L",
                name: "Upper arm.L",
                parent: Some("chest"),
                rest: (
                    translation: (
                        x: -47.0,
                        y: 60.0,
                    ),
                    rotation_rad: -0.47123889803846897,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -47.0,
                        y: 60.0,
                    ),
                    rotation_rad: -0.47123889803846897,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(54.0),
            ),
            (
                id: "forearm.L",
                name: "Forearm.L",
                parent: Some("upper_arm.L"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: -54.0,
                    ),
                    rotation_rad: 0.24434609527920617,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: -54.0,
                    ),
                    rotation_rad: 0.24434609527920617,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(51.0),
            ),
            (
                id: "upper_arm.R",
                name: "Upper arm.R",
                parent: Some("chest"),
                rest: (
                    translation: (
                        x: 47.0,
                        y: 60.0,
                    ),
                    rotation_rad: 0.8552113334772214,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 47.0,
                        y: 60.0,
                    ),
                    rotation_rad: 0.8552113334772214,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(54.0),
            ),
            (
                id: "forearm.R",
                name: "Forearm.R",
                parent: Some("upper_arm.R"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: -54.0,
                    ),
                    rotation_rad: 1.605702911834783,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: -54.0,
                    ),
                    rotation_rad: 1.605702911834783,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(51.0),
            ),
            (
                id: "thigh.L",
                name: "Thigh.L",
                parent: Some("pelvis"),
                rest: (
                    translation: (
                        x: -22.0,
                        y: 0.0,
                    ),
                    rotation_rad: -0.24434609527920617,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -22.0,
                        y: 0.0,
                    ),
                    rotation_rad: -0.24434609527920617,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(51.0),
            ),
            (
                id: "shin.L",
                name: "Shin.L",
                parent: Some("thigh.L"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: -51.0,
                    ),
                    rotation_rad: 0.15707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: -51.0,
                    ),
                    rotation_rad: 0.15707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(52.0),
            ),
            (
                id: "thigh.R",
                name: "Thigh.R",
                parent: Some("pelvis"),
                rest: (
                    translation: (
                        x: 22.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.24434609527920617,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 22.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.24434609527920617,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(51.0),
            ),
            (
                id: "shin.R",
                name: "Shin.R",
                parent: Some("thigh.R"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: -51.0,
                    ),
                    rotation_rad: -0.15707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: -51.0,
                    ),
                    rotation_rad: -0.15707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(52.0),
            ),
            (
                id: "joint_1",
                name: "Wrist",
                parent: Some("root"),
                rest: (
                    translation: (
                        x: 80.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 120.0,
                        y: 190.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(1.0),
            ),
            (
                id: "joint_2",
                name: "Knuckle",
                parent: Some("forearm.R"),
                rest: (
                    translation: (
                        x: 51.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.0,
                        y: -51.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(0.1),
            ),
        ],
    ),
    slots: [
        (
            id: "slot.thigh.L",
            name: "Thigh.L",
            bone: "thigh.L",
            layer: "body",
            default_attachment: Some("orbit.thigh.L"),
            draw_order: 0,
        ),
        (
            id: "slot.thigh.R",
            name: "Thigh.R",
            bone: "thigh.R",
            layer: "body",
            default_attachment: Some("orbit.thigh.R"),
            draw_order: 1,
        ),
        (
            id: "slot.shin.L",
            name: "Shin.L",
            bone: "shin.L",
            layer: "body",
            default_attachment: Some("orbit.shin.L"),
            draw_order: 2,
        ),
        (
            id: "slot.shin.R",
            name: "Shin.R",
            bone: "shin.R",
            layer: "body",
            default_attachment: Some("orbit.shin.R"),
            draw_order: 3,
        ),
        (
            id: "slot.upper_arm.L",
            name: "Upper arm.L",
            bone: "upper_arm.L",
            layer: "body",
            default_attachment: Some("orbit.upper_arm.L"),
            draw_order: 4,
        ),
        (
            id: "slot.forearm.L",
            name: "Forearm.L",
            bone: "forearm.L",
            layer: "body",
            default_attachment: Some("orbit.forearm.L"),
            draw_order: 5,
        ),
        (
            id: "slot.upper_arm.R",
            name: "Upper arm.R",
            bone: "upper_arm.R",
            layer: "body",
            default_attachment: Some("orbit.upper_arm.R"),
            draw_order: 6,
        ),
        (
            id: "slot.forearm.R",
            name: "Forearm.R",
            bone: "forearm.R",
            layer: "body",
            default_attachment: Some("orbit.forearm.R"),
            draw_order: 7,
        ),
        (
            id: "slot.pelvis",
            name: "Pelvis",
            bone: "pelvis",
            layer: "body",
            default_attachment: Some("orbit.pelvis"),
            draw_order: 8,
        ),
        (
            id: "slot.chest",
            name: "Chest",
            bone: "chest",
            layer: "body",
            default_attachment: Some("orbit.chest"),
            draw_order: 9,
        ),
        (
            id: "slot.head",
            name: "Head",
            bone: "head",
            layer: "body",
            default_attachment: Some("orbit.head"),
            draw_order: 10,
        ),
    ],
    skins: [
        (
            id: "orbit",
            name: "Orbit",
            slots: [
                (
                    slot: "slot.thigh.L",
                    attachments: [
                        (
                            id: "orbit.thigh.L",
                            name: "Thigh.L",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: -19.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.thigh.L",
                                region: None,
                                size: (
                                    x: 36.0,
                                    y: 70.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.thigh.R",
                    attachments: [
                        (
                            id: "orbit.thigh.R",
                            name: "Thigh.R",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: -19.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.thigh.R",
                                region: None,
                                size: (
                                    x: 36.0,
                                    y: 70.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.shin.L",
                    attachments: [
                        (
                            id: "orbit.shin.L",
                            name: "Shin.L",
                            pivot: (
                                offset: (
                                    x: -4.5,
                                    y: -26.5,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.shin.L",
                                region: None,
                                size: (
                                    x: 47.0,
                                    y: 85.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.shin.R",
                    attachments: [
                        (
                            id: "orbit.shin.R",
                            name: "Shin.R",
                            pivot: (
                                offset: (
                                    x: 4.5,
                                    y: -26.5,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.shin.R",
                                region: None,
                                size: (
                                    x: 47.0,
                                    y: 85.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.upper_arm.L",
                    attachments: [
                        (
                            id: "orbit.upper_arm.L",
                            name: "Upper arm.L",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: -19.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.upper_arm.L",
                                region: None,
                                size: (
                                    x: 32.0,
                                    y: 70.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.forearm.L",
                    attachments: [
                        (
                            id: "orbit.forearm.L",
                            name: "Forearm.L",
                            pivot: (
                                offset: (
                                    x: 2.5,
                                    y: -30.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.forearm.L",
                                region: None,
                                size: (
                                    x: 39.0,
                                    y: 92.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.upper_arm.R",
                    attachments: [
                        (
                            id: "orbit.upper_arm.R",
                            name: "Upper arm.R",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: -19.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.upper_arm.R",
                                region: None,
                                size: (
                                    x: 32.0,
                                    y: 70.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.forearm.R",
                    attachments: [
                        (
                            id: "orbit.forearm.R",
                            name: "Forearm.R",
                            pivot: (
                                offset: (
                                    x: 2.5,
                                    y: -30.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.forearm.R",
                                region: None,
                                size: (
                                    x: 39.0,
                                    y: 92.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.pelvis",
                    attachments: [
                        (
                            id: "orbit.pelvis",
                            name: "Pelvis",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: -1.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.pelvis",
                                region: None,
                                size: (
                                    x: 78.0,
                                    y: 38.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.chest",
                    attachments: [
                        (
                            id: "orbit.chest",
                            name: "Chest",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 44.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.chest",
                                region: None,
                                size: (
                                    x: 82.0,
                                    y: 92.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.head",
                    attachments: [
                        (
                            id: "orbit.head",
                            name: "Head",
                            pivot: (
                                offset: (
                                    x: 0.5,
                                    y: 48.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "orbit.head",
                                region: None,
                                size: (
                                    x: 145.0,
                                    y: 110.0,
                                ),
                            ),
                        ),
                    ],
                ),
            ],
        ),
    ],
    default_skin: "orbit",
    constraints: [
        (
            id: "ik_1",
            name: "New IK",
            enabled: true,
            blend: 0.0,
            kind: (
                kind: "ik",
                chain: [
                    "upper_arm.R",
                    "forearm.R",
                    "joint_2",
                ],
                target: "joint_1",
                iterations: 32,
                tolerance: 0.001,
                pole: Some((
                    x: 167.39856198572966,
                    y: 21.24888516503492,
                )),
            ),
        ),
    ],
    layers: [
        (
            id: "body",
            name: "Body",
            visible: true,
            locked: false,
            mask: None,
        ),
    ],
    masks: [],
    clips: [
        (
            id: "wave",
            name: "Wave",
            duration_s: 2.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "root",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "pelvis",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -0.05235987755982988,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 0.05235987755982988,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "chest",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 0.05235987755982988,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.08726646259971647,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 0.05235987755982988,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: -0.05235987755982988,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: -0.08726646259971647,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: -0.05235987755982988,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "head",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -0.12217304763960309,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: -0.06981317007977318,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 0.12217304763960309,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 0.06981317007977318,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "upper_arm.L",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.47123889803846897,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -0.29670597283903605,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.47123889803846897,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: -0.6806784082777885,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: -0.47123889803846897,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "forearm.L",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 0.3665191429188092,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "upper_arm.R",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.8552113334772214,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.1868238913561442,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 1.5184364492350666,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 1.58824961931484,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 1.5184364492350666,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 1.58824961931484,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 1.5184364492350666,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 1.1868238913561442,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.8552113334772214,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "forearm.R",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.605702911834783,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.7278759594743864,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 2.0420352248333655,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 1.1868238913561442,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 2.0420352248333655,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 1.1868238913561442,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 2.0420352248333655,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 1.7278759594743864,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 1.605702911834783,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "thigh.L",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -0.29670597283903605,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: -0.19198621771937624,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: -0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "shin.L",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.22689280275926285,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 0.08726646259971647,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "thigh.R",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.29670597283903605,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 0.19198621771937624,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "shin.R",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -0.22689280275926285,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: -0.08726646259971647,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: -0.15707963267948966,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            events: [],
        ),
        (
            id: "clip-e0b08d383cd261bab5f937e19870dcb5",
            name: "Reach",
            duration_s: 2.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "joint_1",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 116.0,
                                y: 159.33334350585938,
                            ),
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.42,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 1.0,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 0.375,
                            value: (
                                x: 90.66668701171876,
                                y: 167.33334350585938,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4583333333333333,
                            value: (
                                x: 90.66668701171876,
                                y: 175.33334350585938,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5833333333333334,
                            value: (
                                x: 125.33337402343751,
                                y: 210.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: (
                                x: 122.66668701171876,
                                y: 256.66668701171875,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.875,
                            value: (
                                x: 113.33337402343751,
                                y: 272.66668701171875,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.1666666666666667,
                            value: (
                                x: 117.33337402343751,
                                y: 264.66668701171875,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.4583333333333333,
                            value: (
                                x: 132.0,
                                y: 230.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666666666667,
                            value: (
                                x: 121.3333740234375,
                                y: 170.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.7916666666666667,
                            value: (
                                x: 110.66668701171876,
                                y: 155.33334350585938,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9166666666666667,
                            value: (
                                x: 114.66668701171876,
                                y: 159.33334350585938,
                            ),
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 0.58,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 116.0,
                                y: 159.3333,
                            ),
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [],
                ),
                (
                    node: "chest",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.42,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 1.0,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 0.4166666666666667,
                            value: (
                                x: 0.0,
                                y: -6.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: 0.0,
                                y: -5.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.7083333333333334,
                            value: (
                                x: 0.0,
                                y: 3.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.875,
                            value: (
                                x: 0.0,
                                y: 6.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: 0.0,
                                y: 5.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.2083333333333333,
                            value: (
                                x: 0.0,
                                y: 2.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666666666667,
                            value: (
                                x: 0.0,
                                y: -3.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.7916666666666667,
                            value: (
                                x: 0.0,
                                y: -2.0,
                            ),
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 0.58,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.42,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 1.0,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 0.017453292519943295,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4166666666666667,
                            value: 0.12217304763960309,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: 0.017453292519943295,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.875,
                            value: -0.13962634015954636,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.17453292519943295,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.2083333333333333,
                            value: -0.12217304763960309,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5416666666666667,
                            value: -0.05235987755982988,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 0.06981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 0.03490658503988659,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 0.58,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "head",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.42,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 1.0,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: -0.06981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4583333333333333,
                            value: -0.20943951023931953,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5833333333333334,
                            value: -0.15707963267948966,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 0.19198621771937624,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9583333333333334,
                            value: 0.4886921905584123,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0833333333333333,
                            value: 0.47123889803846897,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.2916666666666667,
                            value: 0.3839724354387525,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 0.3316125578789226,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: -0.10471975511965977,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: -0.06981317007977318,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 0.58,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "upper_arm.L",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.47123889803846897,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.42,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 1.0,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: -0.4537856055185257,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -0.22689280275926285,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.7083333333333334,
                            value: -0.4537856055185257,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9583333333333334,
                            value: -0.8028514559173915,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: -0.7330382858376184,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.3333333333333333,
                            value: -0.6632251157578452,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5833333333333333,
                            value: -0.6457718232379019,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.7916666666666667,
                            value: -0.3665191429188092,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 0.58,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: -0.47123889803846897,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "forearm.L",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.42,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 1.0,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 0.2916666666666667,
                            value: 0.2617993877991494,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5416666666666666,
                            value: 0.47123889803846897,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 0.3490658503988659,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.12217304763960309,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.1666666666666667,
                            value: 0.17453292519943295,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.4166666666666667,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666666666667,
                            value: 0.3316125578789226,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 0.3490658503988659,
                            interpolation: (
                                mode: "cubic_bezier",
                                control1: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                control2: (
                                    x: 0.58,
                                    y: 1.0,
                                ),
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.24434609527920617,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                    ],
                    scale: [],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            influence_tracks: [
                (
                    constraint: "ik_1",
                    keys: [
                        (
                            time_s: 0.0,
                            value: 1.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            events: [],
        ),
    ],
    poses: [],
    textures: {
        "orbit.chest": "parts/orbit.chest.png",
        "orbit.forearm.L": "parts/orbit.forearm.L.png",
        "orbit.forearm.R": "parts/orbit.forearm.R.png",
        "orbit.head": "parts/orbit.head.png",
        "orbit.pelvis": "parts/orbit.pelvis.png",
        "orbit.shin.L": "parts/orbit.shin.L.png",
        "orbit.shin.R": "parts/orbit.shin.R.png",
        "orbit.thigh.L": "parts/orbit.thigh.L.png",
        "orbit.thigh.R": "parts/orbit.thigh.R.png",
        "orbit.upper_arm.L": "parts/orbit.upper_arm.L.png",
        "orbit.upper_arm.R": "parts/orbit.upper_arm.R.png",
    },
)`;export{n as default};
