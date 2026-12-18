const n=`(
    schema_version: 8,
    name: "Ribbon",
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
                id: "link_1",
                name: "Link 1",
                parent: Some("root"),
                rest: (
                    translation: (
                        x: -168.0,
                        y: -66.0,
                    ),
                    rotation_rad: 1.19029,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -168.0,
                        y: -66.0,
                    ),
                    rotation_rad: 1.19029,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(26.4),
            ),
            (
                id: "link_2",
                name: "Link 2",
                parent: Some("link_1"),
                rest: (
                    translation: (
                        x: 26.3905,
                        y: -0.6096,
                    ),
                    rotation_rad: -0.047397,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 26.3905,
                        y: -0.6096,
                    ),
                    rotation_rad: -0.047397,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(26.4),
            ),
            (
                id: "link_3",
                name: "Link 3",
                parent: Some("link_2"),
                rest: (
                    translation: (
                        x: 26.3867,
                        y: -0.7211,
                    ),
                    rotation_rad: -0.056104,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 26.3867,
                        y: -0.7211,
                    ),
                    rotation_rad: -0.056104,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(26.4),
            ),
            (
                id: "link_4",
                name: "Link 4",
                parent: Some("link_3"),
                rest: (
                    translation: (
                        x: 26.3806,
                        y: -0.8705,
                    ),
                    rotation_rad: -0.067877,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 26.3806,
                        y: -0.8705,
                    ),
                    rotation_rad: -0.067877,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(26.4),
            ),
            (
                id: "link_5",
                name: "Link 5",
                parent: Some("link_4"),
                rest: (
                    translation: (
                        x: 26.3704,
                        y: -1.0735,
                    ),
                    rotation_rad: -0.084292,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 26.3704,
                        y: -1.0735,
                    ),
                    rotation_rad: -0.084292,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(26.4),
            ),
            (
                id: "link_6",
                name: "Link 6",
                parent: Some("link_5"),
                rest: (
                    translation: (
                        x: 26.3528,
                        y: -1.3519,
                    ),
                    rotation_rad: -0.10689,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 26.3528,
                        y: -1.3519,
                    ),
                    rotation_rad: -0.10689,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(26.4),
            ),
            (
                id: "head",
                name: "Lantern",
                parent: Some("link_6"),
                rest: (
                    translation: (
                        x: 26.3199,
                        y: -1.7583,
                    ),
                    rotation_rad: -0.139533,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 26.3199,
                        y: -1.7583,
                    ),
                    rotation_rad: -0.139533,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
        ],
    ),
    slots: [
        (
            id: "slot.moon",
            name: "Moon",
            bone: "root",
            layer: "base",
            default_attachment: Some("ribbon.moon"),
            draw_order: 0,
        ),
        (
            id: "slot.link_1",
            name: "Link 1",
            bone: "link_1",
            layer: "base",
            default_attachment: Some("ribbon.link_1"),
            draw_order: 1,
        ),
        (
            id: "slot.link_2",
            name: "Link 2",
            bone: "link_2",
            layer: "base",
            default_attachment: Some("ribbon.link_2"),
            draw_order: 2,
        ),
        (
            id: "slot.link_3",
            name: "Link 3",
            bone: "link_3",
            layer: "base",
            default_attachment: Some("ribbon.link_3"),
            draw_order: 3,
        ),
        (
            id: "slot.link_4",
            name: "Link 4",
            bone: "link_4",
            layer: "base",
            default_attachment: Some("ribbon.link_4"),
            draw_order: 4,
        ),
        (
            id: "slot.link_5",
            name: "Link 5",
            bone: "link_5",
            layer: "base",
            default_attachment: Some("ribbon.link_5"),
            draw_order: 5,
        ),
        (
            id: "slot.link_6",
            name: "Link 6",
            bone: "link_6",
            layer: "base",
            default_attachment: Some("ribbon.link_6"),
            draw_order: 6,
        ),
        (
            id: "slot.head",
            name: "Lantern",
            bone: "head",
            layer: "base",
            default_attachment: Some("ribbon.head"),
            draw_order: 7,
        ),
    ],
    skins: [
        (
            id: "ribbon",
            name: "Ribbon",
            slots: [
                (
                    slot: "slot.moon",
                    attachments: [
                        (
                            id: "ribbon.moon",
                            name: "Moon",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "moon",
                                region: None,
                                size: (
                                    x: 380.0,
                                    y: 260.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.link_1",
                    attachments: [
                        (
                            id: "ribbon.link_1",
                            name: "Ribbon 1",
                            pivot: (
                                offset: (
                                    x: 13.2,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "ribbon",
                                region: None,
                                size: (
                                    x: 28.8,
                                    y: 15.6,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.link_2",
                    attachments: [
                        (
                            id: "ribbon.link_2",
                            name: "Ribbon 2",
                            pivot: (
                                offset: (
                                    x: 13.2,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "ribbon",
                                region: None,
                                size: (
                                    x: 28.8,
                                    y: 15.6,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.link_3",
                    attachments: [
                        (
                            id: "ribbon.link_3",
                            name: "Ribbon 3",
                            pivot: (
                                offset: (
                                    x: 13.2,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "ribbon",
                                region: None,
                                size: (
                                    x: 28.8,
                                    y: 15.6,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.link_4",
                    attachments: [
                        (
                            id: "ribbon.link_4",
                            name: "Ribbon 4",
                            pivot: (
                                offset: (
                                    x: 13.2,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "ribbon",
                                region: None,
                                size: (
                                    x: 28.8,
                                    y: 15.6,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.link_5",
                    attachments: [
                        (
                            id: "ribbon.link_5",
                            name: "Ribbon 5",
                            pivot: (
                                offset: (
                                    x: 13.2,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "ribbon",
                                region: None,
                                size: (
                                    x: 28.8,
                                    y: 15.6,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.link_6",
                    attachments: [
                        (
                            id: "ribbon.link_6",
                            name: "Ribbon 6",
                            pivot: (
                                offset: (
                                    x: 13.2,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "ribbon",
                                region: None,
                                size: (
                                    x: 28.8,
                                    y: 15.6,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.head",
                    attachments: [
                        (
                            id: "ribbon.head",
                            name: "Lantern",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "lamp",
                                region: None,
                                size: (
                                    x: 20.4,
                                    y: 20.4,
                                ),
                            ),
                        ),
                    ],
                ),
            ],
        ),
    ],
    default_skin: "ribbon",
    constraints: [
        (
            id: "travel_0",
            name: "Travel 0",
            enabled: true,
            blend: 1.0,
            kind: (
                kind: "bone_path",
                chain: [
                    "link_1",
                    "link_2",
                    "link_3",
                    "link_4",
                    "link_5",
                    "link_6",
                ],
                path: (
                    start: (
                        x: -168.0,
                        y: -66.0,
                    ),
                    segments: [
                        (
                            kind: "cubic",
                            control1: (
                                x: -96.0,
                                y: 114.0,
                            ),
                            control2: (
                                x: 12.0,
                                y: 132.0,
                            ),
                            to: (
                                x: 84.0,
                                y: 36.0,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 126.0,
                                y: -18.0,
                            ),
                            control2: (
                                x: 150.0,
                                y: -72.0,
                            ),
                            to: (
                                x: 156.0,
                                y: -102.0,
                            ),
                        ),
                    ],
                    closed: false,
                ),
                spacing: 26.4,
                start: 0.0,
            ),
        ),
    ],
    layers: [
        (
            id: "base",
            name: "Base",
            visible: true,
            locked: false,
            mask: None,
        ),
    ],
    masks: [],
    clips: [
        (
            id: "travel",
            name: "Travel",
            duration_s: 4.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "head",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.25,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: -0.25,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            path_tracks: [
                (
                    constraint: "travel_0",
                    start: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 66.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 132.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 198.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 264.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 198.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 132.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 66.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    spacing: [],
                ),
            ],
            events: [],
        ),
        (
            id: "hover",
            name: "Hover",
            duration_s: 2.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "head",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.35,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: -0.35,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            path_tracks: [
                (
                    constraint: "travel_0",
                    start: [
                        (
                            time_s: 0.0,
                            value: 132.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 132.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    spacing: [],
                ),
            ],
            events: [],
        ),
    ],
    poses: [],
    textures: {
        "lamp": "parts/lamp.png",
        "moon": "parts/moon.png",
        "ribbon": "parts/ribbon.png",
    },
)`;export{n as default};
