const n=`(
    schema_version: 2,
    name: "Owl",
    units: (
        pixels_per_unit: 1.0,
    ),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "root",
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
                id: "branch-1",
                name: "branch-1",
                parent: Some("root"),
                rest: (
                    translation: (
                        x: -579.3006,
                        y: -239.1146,
                    ),
                    rotation_rad: 0.4830111438431707,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -579.3006,
                        y: -239.1146,
                    ),
                    rotation_rad: 0.4830111438431707,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(487.0426),
            ),
            (
                id: "branch-2",
                name: "branch-2",
                parent: Some("branch-1"),
                rest: (
                    translation: (
                        x: 487.0425,
                        y: 0.0,
                    ),
                    rotation_rad: -0.5271001678771873,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 487.0425,
                        y: 0.0,
                    ),
                    rotation_rad: -0.5271001678771873,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(391.4483),
            ),
            (
                id: "owl-base",
                name: "owl-base",
                parent: Some("branch-2"),
                rest: (
                    translation: (
                        x: 139.7697,
                        y: 56.42808,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 139.7697,
                        y: 56.42808,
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
                id: "body-top-control",
                name: "body-top-control",
                parent: Some("owl-base"),
                rest: (
                    translation: (
                        x: -3.850984,
                        y: 227.5667,
                    ),
                    rotation_rad: 1.614885438095376,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -3.850984,
                        y: 227.5667,
                    ),
                    rotation_rad: 1.614885438095376,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "branch-3",
                name: "branch-3",
                parent: Some("branch-2"),
                rest: (
                    translation: (
                        x: 391.4483,
                        y: 0.0,
                    ),
                    rotation_rad: 0.5262534213905823,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 391.4483,
                        y: 0.0,
                    ),
                    rotation_rad: 0.5262534213905823,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(231.5129),
            ),
            (
                id: "branch-4",
                name: "branch-4",
                parent: Some("branch-3"),
                rest: (
                    translation: (
                        x: 231.51292,
                        y: 0.0,
                    ),
                    rotation_rad: 0.678985438903354,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 231.51292,
                        y: 0.0,
                    ),
                    rotation_rad: 0.678985438903354,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(158.83357),
            ),
            (
                id: "branch-5",
                name: "branch-5",
                parent: Some("branch-4"),
                rest: (
                    translation: (
                        x: 158.83353,
                        y: 0.0,
                    ),
                    rotation_rad: -0.45753689403971465,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 158.83353,
                        y: 0.0,
                    ),
                    rotation_rad: -0.45753689403971465,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(82.96429),
            ),
            (
                id: "branch-6",
                name: "branch-6",
                parent: Some("branch-5"),
                rest: (
                    translation: (
                        x: -79.95209,
                        y: -20.15433,
                    ),
                    rotation_rad: 1.2004275111449636,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -79.95209,
                        y: -20.15433,
                    ),
                    rotation_rad: 1.2004275111449636,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(105.48726),
            ),
            (
                id: "head",
                name: "head",
                parent: Some("body-top-control"),
                rest: (
                    translation: (
                        x: 51.00058,
                        y: 0.328029,
                    ),
                    rotation_rad: -1.5707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 51.00058,
                        y: 0.328029,
                    ),
                    rotation_rad: -1.5707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "control",
                name: "control",
                parent: Some("head"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 126.65994,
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
                        y: 126.65994,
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
                id: "control-back",
                name: "control-back",
                parent: Some("head"),
                rest: (
                    translation: (
                        x: 1.7386526,
                        y: 75.80997,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 1.7386526,
                        y: 75.80997,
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
                id: "leaf-1",
                name: "leaf-1",
                parent: Some("branch-1"),
                rest: (
                    translation: (
                        x: 81.7837,
                        y: 61.0114,
                    ),
                    rotation_rad: 1.0316641208538482,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.7837,
                        y: 61.0114,
                    ),
                    rotation_rad: 1.0316641208538482,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(170.882),
            ),
            (
                id: "leaf-2",
                name: "leaf-2",
                parent: Some("branch-4"),
                rest: (
                    translation: (
                        x: 116.86362,
                        y: -14.043976,
                    ),
                    rotation_rad: -1.2981968415844063,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 116.86362,
                        y: -14.043976,
                    ),
                    rotation_rad: -1.2981968415844063,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(177.5374),
            ),
            (
                id: "leaf-3",
                name: "leaf-3",
                parent: Some("branch-3"),
                rest: (
                    translation: (
                        x: -15.263748,
                        y: 6.373443,
                    ),
                    rotation_rad: -1.050688733299362,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -15.263748,
                        y: 6.373443,
                    ),
                    rotation_rad: -1.050688733299362,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(206.7426),
            ),
            (
                id: "leaf-4",
                name: "leaf-4",
                parent: Some("branch-6"),
                rest: (
                    translation: (
                        x: 110.9916,
                        y: 4.180542,
                    ),
                    rotation_rad: 1.3384746773973055,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 110.9916,
                        y: 4.180542,
                    ),
                    rotation_rad: 1.3384746773973055,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(152.2175),
            ),
            (
                id: "leaf-5",
                name: "leaf-5",
                parent: Some("branch-5"),
                rest: (
                    translation: (
                        x: 82.96435,
                        y: 0.0,
                    ),
                    rotation_rad: 0.7121863136652665,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 82.96435,
                        y: 0.0,
                    ),
                    rotation_rad: 0.7121863136652665,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(186.26494),
            ),
            (
                id: "leaf-6",
                name: "leaf-6",
                parent: Some("branch-6"),
                rest: (
                    translation: (
                        x: 105.48727,
                        y: 0.0,
                    ),
                    rotation_rad: 0.015527410702159404,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 105.48727,
                        y: 0.0,
                    ),
                    rotation_rad: 0.015527410702159404,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(201.9412),
            ),
            (
                id: "leaf-7",
                name: "leaf-7",
                parent: Some("branch-1"),
                rest: (
                    translation: (
                        x: 214.6189,
                        y: 12.993065,
                    ),
                    rotation_rad: 0.5304891085923698,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 214.6189,
                        y: 12.993065,
                    ),
                    rotation_rad: 0.5304891085923698,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(155.85577),
            ),
            (
                id: "tail-feathers",
                name: "tail-feathers",
                parent: Some("owl-base"),
                rest: (
                    translation: (
                        x: -0.4635892,
                        y: -20.62048,
                    ),
                    rotation_rad: -1.53555708199958,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -0.4635892,
                        y: -20.62048,
                    ),
                    rotation_rad: -1.53555708199958,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: Some(155.042),
            ),
        ],
    ),
    slots: [
        (
            id: "feather-3",
            name: "feather-3",
            bone: "tail-feathers",
            layer: "art",
            default_attachment: Some("feather-3"),
            draw_order: 0,
        ),
        (
            id: "feather-2",
            name: "feather-2",
            bone: "tail-feathers",
            layer: "art",
            default_attachment: Some("feather-2"),
            draw_order: 1,
        ),
        (
            id: "feather-1",
            name: "feather-1",
            bone: "tail-feathers",
            layer: "art",
            default_attachment: Some("feather-1"),
            draw_order: 2,
        ),
        (
            id: "body",
            name: "body",
            bone: "owl-base",
            layer: "art",
            default_attachment: Some("body"),
            draw_order: 3,
        ),
        (
            id: "wood",
            name: "wood",
            bone: "branch-1",
            layer: "art",
            default_attachment: Some("wood"),
            draw_order: 4,
        ),
        (
            id: "R_wing",
            name: "R_wing",
            bone: "body-top-control",
            layer: "art",
            default_attachment: Some("R_wing"),
            draw_order: 5,
        ),
        (
            id: "L_wing",
            name: "L_wing",
            bone: "body-top-control",
            layer: "art",
            default_attachment: Some("L_wing"),
            draw_order: 6,
        ),
        (
            id: "R_foot",
            name: "R_foot",
            bone: "branch-2",
            layer: "art",
            default_attachment: Some("R_foot"),
            draw_order: 7,
        ),
        (
            id: "L_foot",
            name: "L_foot",
            bone: "branch-2",
            layer: "art",
            default_attachment: Some("L_foot"),
            draw_order: 8,
        ),
        (
            id: "head-base",
            name: "head-base",
            bone: "head",
            layer: "art",
            default_attachment: Some("head-base"),
            draw_order: 9,
        ),
        (
            id: "R_eye-iris",
            name: "R_eye-iris",
            bone: "control",
            layer: "art",
            default_attachment: Some("R_eye-iris"),
            draw_order: 10,
        ),
        (
            id: "R_eye-pupil",
            name: "R_eye-pupil",
            bone: "control",
            layer: "art",
            default_attachment: Some("R_eye-pupil"),
            draw_order: 11,
        ),
        (
            id: "R_eye-light",
            name: "R_eye-light",
            bone: "control",
            layer: "art",
            default_attachment: Some("R_eye-light"),
            draw_order: 12,
        ),
        (
            id: "L_eye-iris",
            name: "L_eye-iris",
            bone: "control",
            layer: "art",
            default_attachment: Some("L_eye-iris"),
            draw_order: 13,
        ),
        (
            id: "L_eye-pupil",
            name: "L_eye-pupil",
            bone: "control",
            layer: "art",
            default_attachment: Some("L_eye-pupil"),
            draw_order: 14,
        ),
        (
            id: "L_eye-light",
            name: "L_eye-light",
            bone: "control",
            layer: "art",
            default_attachment: Some("L_eye-light"),
            draw_order: 15,
        ),
        (
            id: "R_eye-closed",
            name: "R_eye-closed",
            bone: "control",
            layer: "art",
            default_attachment: None,
            draw_order: 16,
        ),
        (
            id: "L_eye-closed",
            name: "L_eye-closed",
            bone: "control",
            layer: "art",
            default_attachment: None,
            draw_order: 17,
        ),
        (
            id: "beak-down",
            name: "beak-down",
            bone: "head",
            layer: "art",
            default_attachment: Some("beak-down"),
            draw_order: 18,
        ),
        (
            id: "beak",
            name: "beak",
            bone: "head",
            layer: "art",
            default_attachment: Some("beak"),
            draw_order: 19,
        ),
        (
            id: "leaf-7",
            name: "leaf-7",
            bone: "leaf-7",
            layer: "art",
            default_attachment: Some("leaf-7"),
            draw_order: 20,
        ),
        (
            id: "leaf-6",
            name: "leaf-6",
            bone: "leaf-6",
            layer: "art",
            default_attachment: Some("leaf-6"),
            draw_order: 21,
        ),
        (
            id: "leaf-5",
            name: "leaf-5",
            bone: "leaf-5",
            layer: "art",
            default_attachment: Some("leaf-5"),
            draw_order: 22,
        ),
        (
            id: "leaf-4",
            name: "leaf-4",
            bone: "leaf-4",
            layer: "art",
            default_attachment: Some("leaf-4"),
            draw_order: 23,
        ),
        (
            id: "leaf-3",
            name: "leaf-3",
            bone: "leaf-3",
            layer: "art",
            default_attachment: Some("leaf-3"),
            draw_order: 24,
        ),
        (
            id: "leaf-2",
            name: "leaf-2",
            bone: "leaf-2",
            layer: "art",
            default_attachment: Some("leaf-2"),
            draw_order: 25,
        ),
        (
            id: "leaf-1",
            name: "leaf-1",
            bone: "leaf-1",
            layer: "art",
            default_attachment: Some("leaf-1"),
            draw_order: 26,
        ),
    ],
    skins: [
        (
            id: "owl",
            name: "Owl",
            slots: [
                (
                    slot: "feather-3",
                    attachments: [
                        (
                            id: "feather-3",
                            name: "feather-3",
                            pivot: (
                                offset: (
                                    x: 83.66147,
                                    y: 7.467292,
                                ),
                                rotation_rad: 1.579646018767134,
                            ),
                            kind: (
                                kind: "image",
                                asset: "feather-3",
                                region: None,
                                size: (
                                    x: 111.0,
                                    y: 152.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "feather-2",
                    attachments: [
                        (
                            id: "feather-2",
                            name: "feather-2",
                            pivot: (
                                offset: (
                                    x: 70.22397,
                                    y: -56.15412,
                                ),
                                rotation_rad: 1.579646018767134,
                            ),
                            kind: (
                                kind: "image",
                                asset: "feather-2",
                                region: None,
                                size: (
                                    x: 124.0,
                                    y: 130.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "feather-1",
                    attachments: [
                        (
                            id: "feather-1",
                            name: "feather-1",
                            pivot: (
                                offset: (
                                    x: 66.77273,
                                    y: 51.31955,
                                ),
                                rotation_rad: 1.579646018767134,
                            ),
                            kind: (
                                kind: "image",
                                asset: "feather-1",
                                region: None,
                                size: (
                                    x: 117.0,
                                    y: 119.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "body",
                    attachments: [
                        (
                            id: "body",
                            name: "body",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "body",
                                region: None,
                                vertices: [
                                    (
                                        x: -76.99999127761296,
                                        y: -83.77999755569459,
                                    ),
                                    (
                                        x: 106.53007745189632,
                                        y: -75.68011400350807,
                                    ),
                                    (
                                        x: 186.97,
                                        y: -9.149999999999991,
                                    ),
                                    (
                                        x: 250.850657983381,
                                        y: 73.62129105541433,
                                    ),
                                    (
                                        x: 246.12587316635833,
                                        y: 180.76913202409105,
                                    ),
                                    (
                                        x: 206.23113615856937,
                                        y: 253.25099266459225,
                                    ),
                                    (
                                        x: 93.8101916594952,
                                        y: 316.13716950764814,
                                    ),
                                    (
                                        x: -123.9080310627031,
                                        y: 306.53194204093774,
                                    ),
                                    (
                                        x: -204.2301912584649,
                                        y: 237.42460030732468,
                                    ),
                                    (
                                        x: -249.9441914498958,
                                        y: 171.44716879455586,
                                    ),
                                    (
                                        x: -244.31162352044703,
                                        y: 43.77989498082432,
                                    ),
                                    (
                                        x: -177.6,
                                        y: -29.799999999999997,
                                    ),
                                    (
                                        x: -2.37257369585541,
                                        y: 166.3821520424327,
                                    ),
                                    (
                                        x: 0.21064384480120069,
                                        y: 4.312213924678247,
                                    ),
                                    (
                                        x: -132.46999999999997,
                                        y: 8.740000000000009,
                                    ),
                                    (
                                        x: -135.54146779717146,
                                        y: 155.93384452809065,
                                    ),
                                    (
                                        x: -7.836374060891108,
                                        y: 264.35679603225503,
                                    ),
                                    (
                                        x: 131.03999999999996,
                                        y: 15.800000000000004,
                                    ),
                                    (
                                        x: 119.6490066195412,
                                        y: 170.6236299205022,
                                    ),
                                    (
                                        x: 104.32717064889948,
                                        y: 259.03521373609476,
                                    ),
                                    (
                                        x: -131.68355290484746,
                                        y: 249.76407207841112,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 0.32567,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.6960349,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.8639642,
                                        y: 0.8394722,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.6357221,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.36211514,
                                    ),
                                    (
                                        x: 0.9260752,
                                        y: 0.17291874,
                                    ),
                                    (
                                        x: 0.7052365,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.2658595,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.09793023,
                                        y: 0.16709727,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.3300974,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.6560972,
                                    ),
                                    (
                                        x: 0.12783536,
                                        y: 0.851115,
                                    ),
                                    (
                                        x: 0.4982006,
                                        y: 0.370847,
                                    ),
                                    (
                                        x: 0.4889987,
                                        y: 0.7841685,
                                    ),
                                    (
                                        x: 0.2221521,
                                        y: 0.757972,
                                    ),
                                    (
                                        x: 0.2290536,
                                        y: 0.3824898,
                                    ),
                                    (
                                        x: 0.4959,
                                        y: 0.12052585,
                                    ),
                                    (
                                        x: 0.7535451,
                                        y: 0.7696148,
                                    ),
                                    (
                                        x: 0.7443437,
                                        y: 0.3737578,
                                    ),
                                    (
                                        x: 0.7213397,
                                        y: 0.1467222,
                                    ),
                                    (
                                        x: 0.24515615,
                                        y: 0.14381124,
                                    ),
                                ],
                                triangles: [
                                    (18, 5, 19),
                                    (15, 20, 8),
                                    (18, 4, 5),
                                    (9, 15, 8),
                                    (15, 12, 20),
                                    (12, 19, 16),
                                    (20, 12, 16),
                                    (12, 18, 19),
                                    (10, 15, 9),
                                    (12, 15, 14),
                                    (17, 18, 12),
                                    (16, 6, 7),
                                    (20, 16, 7),
                                    (16, 19, 6),
                                    (5, 6, 19),
                                    (20, 7, 8),
                                    (18, 3, 4),
                                    (13, 12, 14),
                                    (17, 3, 18),
                                    (2, 3, 17),
                                    (11, 14, 10),
                                    (0, 13, 14),
                                    (11, 0, 14),
                                    (1, 17, 13),
                                    (1, 2, 17),
                                    (0, 1, 13),
                                    (17, 12, 13),
                                    (14, 15, 10),
                                ],
                                bone_influences: [
                                    (
                                        bone: "owl-base",
                                        weights: [
                                            0.9818,
                                            0.9604,
                                            1.0,
                                            0.58,
                                            0.244,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.36505,
                                            0.62057,
                                            1.0,
                                            0.1,
                                            0.75,
                                            1.0,
                                            0.14,
                                            0.0,
                                            1.0,
                                            0.21,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                    (
                                        bone: "body-top-control",
                                        weights: [
                                            0.0182,
                                            0.0396,
                                            0.0,
                                            0.42,
                                            0.756,
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            0.63495,
                                            0.37943,
                                            0.0,
                                            0.9,
                                            0.25,
                                            0.0,
                                            0.86,
                                            1.0,
                                            0.0,
                                            0.79,
                                            1.0,
                                            1.0,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "wood",
                    attachments: [
                        (
                            id: "wood",
                            name: "wood",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "wood",
                                region: None,
                                vertices: [
                                    (
                                        x: 46.940000000000055,
                                        y: -64.00999999999999,
                                    ),
                                    (
                                        x: 109.80000000000008,
                                        y: -64.90000000000003,
                                    ),
                                    (
                                        x: 187.66000000000005,
                                        y: -64.09000000000003,
                                    ),
                                    (
                                        x: 213.6800000000001,
                                        y: -38.52000000000001,
                                    ),
                                    (
                                        x: 312.85,
                                        y: -17.710000000000022,
                                    ),
                                    (
                                        x: 404.6700000000001,
                                        y: -31.78,
                                    ),
                                    (
                                        x: 452.3003532879836,
                                        y: -51.01125474587306,
                                    ),
                                    (
                                        x: 545.5845521650269,
                                        y: -43.72289812493044,
                                    ),
                                    (
                                        x: 794.3944371904838,
                                        y: -200.0383280905359,
                                    ),
                                    (
                                        x: 813.2822893058249,
                                        y: -215.4982005982121,
                                    ),
                                    (
                                        x: 832.2607399940387,
                                        y: -217.97684016398796,
                                    ),
                                    (
                                        x: 871.8554443483586,
                                        y: -213.27931072233864,
                                    ),
                                    (
                                        x: 975.9659827351325,
                                        y: -224.49746996599748,
                                    ),
                                    (
                                        x: 1045.313038926951,
                                        y: -215.59683118908845,
                                    ),
                                    (
                                        x: 1061.9484929993257,
                                        y: -214.8413745522493,
                                    ),
                                    (
                                        x: 1076.0790488369955,
                                        y: -205.3901551588121,
                                    ),
                                    (
                                        x: 1130.096656981809,
                                        y: -187.59444830019703,
                                    ),
                                    (
                                        x: 1160.6110318225851,
                                        y: -129.95913176757546,
                                    ),
                                    (
                                        x: 1204.4535244236126,
                                        y: -113.1456707098557,
                                    ),
                                    (
                                        x: 1273.5177830263876,
                                        y: -89.29445619350315,
                                    ),
                                    (
                                        x: 1267.6914537625828,
                                        y: -76.61200819204336,
                                    ),
                                    (
                                        x: 1256.2306428669328,
                                        y: -65.76700877887805,
                                    ),
                                    (
                                        x: 1238.5599911767324,
                                        y: -69.4119783597379,
                                    ),
                                    (
                                        x: 1160.9428867697648,
                                        y: -84.47872647197065,
                                    ),
                                    (
                                        x: 1117.7283037742238,
                                        y: -131.2589812228177,
                                    ),
                                    (
                                        x: 1144.5409962378278,
                                        y: -12.362448496156446,
                                    ),
                                    (
                                        x: 1115.723419641461,
                                        y: -11.189512388546577,
                                    ),
                                    (
                                        x: 1099.0587144581618,
                                        y: -132.55155176311266,
                                    ),
                                    (
                                        x: 1096.9968930623334,
                                        y: -147.5747101337462,
                                    ),
                                    (
                                        x: 1072.2718608508894,
                                        y: -168.8797358419376,
                                    ),
                                    (
                                        x: 1054.1093229087635,
                                        y: -183.01205765786847,
                                    ),
                                    (
                                        x: 1039.338189371947,
                                        y: -186.4913061794168,
                                    ),
                                    (
                                        x: 1005.9276996709916,
                                        y: -175.2428222842259,
                                    ),
                                    (
                                        x: 846.3339235794889,
                                        y: -179.50768131911013,
                                    ),
                                    (
                                        x: 827.9122711964718,
                                        y: -178.98777446705674,
                                    ),
                                    (
                                        x: 810.9244112497179,
                                        y: -166.90638987810695,
                                    ),
                                    (
                                        x: 555.8523757044886,
                                        y: 11.312007139885878,
                                    ),
                                    (
                                        x: 440.93,
                                        y: 34.41000000000001,
                                    ),
                                    (
                                        x: 313.11,
                                        y: 44.47999999999999,
                                    ),
                                    (
                                        x: 187.05000000000007,
                                        y: 11.390000000000027,
                                    ),
                                    (
                                        x: 87.08000000000004,
                                        y: 72.55000000000001,
                                    ),
                                    (
                                        x: -42.33999999999992,
                                        y: 58.56999999999999,
                                    ),
                                    (
                                        x: -73.5,
                                        y: -0.8499999999999943,
                                    ),
                                    (
                                        x: 485.7087120619924,
                                        y: 1.6263948956995833,
                                    ),
                                    (
                                        x: 823.5985300356404,
                                        y: -196.9380275436056,
                                    ),
                                    (
                                        x: 1056.797588691644,
                                        y: -197.28426126830217,
                                    ),
                                    (
                                        x: 1107.913093958222,
                                        y: -137.3425374416637,
                                    ),
                                    (
                                        x: 1181.8453447365714,
                                        y: -97.57421882527149,
                                    ),
                                    (
                                        x: 1258.4121122989588,
                                        y: -80.47612801439215,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 0.11020538,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.15565595,
                                        y: 0.9533558,
                                    ),
                                    (
                                        x: 0.21122804,
                                        y: 0.8928007,
                                    ),
                                    (
                                        x: 0.2202767,
                                        y: 0.8357696,
                                    ),
                                    (
                                        x: 0.2836202,
                                        y: 0.7298846,
                                    ),
                                    (
                                        x: 0.3548083,
                                        y: 0.6803213,
                                    ),
                                    (
                                        x: 0.3962345,
                                        y: 0.6719567,
                                    ),
                                    (
                                        x: 0.4604322,
                                        y: 0.5902065,
                                    ),
                                    (
                                        x: 0.697831,
                                        y: 0.6277687,
                                    ),
                                    (
                                        x: 0.7172037,
                                        y: 0.6358485,
                                    ),
                                    (
                                        x: 0.7317548,
                                        y: 0.6249798,
                                    ),
                                    (
                                        x: 0.758403,
                                        y: 0.5879535,
                                    ),
                                    (
                                        x: 0.837343,
                                        y: 0.524873,
                                    ),
                                    (
                                        x: 0.8837623,
                                        y: 0.4590444,
                                    ),
                                    (
                                        x: 0.895416,
                                        y: 0.4452508,
                                    ),
                                    (
                                        x: 0.902003,
                                        y: 0.42072675,
                                    ),
                                    (
                                        x: 0.9340723,
                                        y: 0.3536547,
                                    ),
                                    (
                                        x: 0.9342782,
                                        y: 0.24656917,
                                    ),
                                    (
                                        x: 0.959416,
                                        y: 0.18868747,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.10133296,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.04501116,
                                    ),
                                    (
                                        x: 0.9787395,
                                        y: 0.08030228,
                                    ),
                                    (
                                        x: 0.9674272,
                                        y: 0.0990802,
                                    ),
                                    (
                                        x: 0.9173948,
                                        y: 0.18018347,
                                    ),
                                    (
                                        x: 0.9039913,
                                        y: 0.2811654,
                                    ),
                                    (
                                        x: 0.8784807,
                                        y: 0.08781576,
                                    ),
                                    (
                                        x: 0.857356,
                                        y: 0.10809153,
                                    ),
                                    (
                                        x: 0.8910771,
                                        y: 0.2972807,
                                    ),
                                    (
                                        x: 0.8952506,
                                        y: 0.3206958,
                                    ),
                                    (
                                        x: 0.8855232,
                                        y: 0.3705449,
                                    ),
                                    (
                                        x: 0.8778114,
                                        y: 0.4049487,
                                    ),
                                    (
                                        x: 0.868521,
                                        y: 0.421274,
                                    ),
                                    (
                                        x: 0.8403108,
                                        y: 0.4303932,
                                    ),
                                    (
                                        x: 0.7273764,
                                        y: 0.5583005,
                                    ),
                                    (
                                        x: 0.7139605,
                                        y: 0.571599,
                                    ),
                                    (
                                        x: 0.6972236,
                                        y: 0.566993,
                                    ),
                                    (
                                        x: 0.4470902,
                                        y: 0.5023443,
                                    ),
                                    (
                                        x: 0.35592005,
                                        y: 0.5564133,
                                    ),
                                    (
                                        x: 0.260395,
                                        y: 0.6392475,
                                    ),
                                    (
                                        x: 0.18238203,
                                        y: 0.7834937,
                                    ),
                                    (
                                        x: 0.08761868,
                                        y: 0.7708107,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.8898385,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.4003932,
                                        y: 0.5699305,
                                    ),
                                    (
                                        x: 0.7176215,
                                        y: 0.6009878,
                                    ),
                                    (
                                        x: 0.8851108,
                                        y: 0.4236546,
                                    ),
                                    (
                                        x: 0.8992377,
                                        y: 0.2975051,
                                    ),
                                    (
                                        x: 0.9373252,
                                        y: 0.1832851,
                                    ),
                                    (
                                        x: 0.9858357,
                                        y: 0.1000292,
                                    ),
                                ],
                                triangles: [
                                    (24, 25, 26),
                                    (27, 24, 26),
                                    (19, 21, 48),
                                    (22, 48, 21),
                                    (19, 20, 21),
                                    (47, 22, 23),
                                    (18, 22, 47),
                                    (48, 22, 18),
                                    (19, 48, 18),
                                    (46, 24, 27),
                                    (28, 46, 27),
                                    (17, 47, 23),
                                    (17, 18, 47),
                                    (24, 17, 23),
                                    (16, 17, 24),
                                    (46, 16, 24),
                                    (28, 16, 46),
                                    (29, 16, 28),
                                    (15, 16, 29),
                                    (45, 29, 30),
                                    (29, 45, 15),
                                    (14, 15, 45),
                                    (45, 30, 31),
                                    (13, 45, 31),
                                    (13, 14, 45),
                                    (32, 13, 31),
                                    (12, 13, 32),
                                    (12, 32, 33),
                                    (11, 12, 33),
                                    (33, 44, 11),
                                    (33, 34, 44),
                                    (10, 11, 44),
                                    (10, 44, 9),
                                    (7, 35, 36),
                                    (43, 7, 36),
                                    (44, 35, 8),
                                    (44, 34, 35),
                                    (9, 44, 8),
                                    (7, 8, 35),
                                    (6, 7, 43),
                                    (43, 36, 37),
                                    (43, 37, 5),
                                    (5, 37, 38),
                                    (43, 5, 6),
                                    (4, 5, 38),
                                    (4, 38, 39),
                                    (3, 4, 39),
                                    (2, 3, 39),
                                    (2, 40, 1),
                                    (2, 39, 40),
                                    (41, 1, 40),
                                    (0, 41, 42),
                                    (1, 41, 0),
                                ],
                                bone_influences: [
                                    (
                                        bone: "branch-1",
                                        weights: [
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            0.87274,
                                            1e-5,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            0.55579,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                    (
                                        bone: "branch-2",
                                        weights: [
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.12726,
                                            0.99999,
                                            1.0,
                                            0.6578,
                                            0.23428,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.04218,
                                            0.61297,
                                            0.98073,
                                            1.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.44421,
                                            0.56026,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                    (
                                        bone: "branch-3",
                                        weights: [
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.3422,
                                            0.76572,
                                            1.0,
                                            1.0,
                                            0.91238,
                                            0.53313,
                                            0.14373,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.34735,
                                            0.97536,
                                            1.0,
                                            0.95782,
                                            0.38703,
                                            0.01927,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.43974,
                                            0.48669,
                                            0.0,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                    (
                                        bone: "branch-4",
                                        weights: [
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.08762,
                                            0.46687,
                                            0.85627,
                                            0.99998,
                                            0.99739,
                                            0.08864,
                                            0.0,
                                            0.0,
                                            2e-5,
                                            0.00018,
                                            0.82914,
                                            1.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            1.0,
                                            0.99766,
                                            0.65265,
                                            0.02464,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.51331,
                                            1.0,
                                            0.45723,
                                            0.0,
                                        ],
                                    ),
                                    (
                                        bone: "branch-5",
                                        weights: [
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            2e-5,
                                            0.00261,
                                            0.91136,
                                            1.0,
                                            1.0,
                                            0.99998,
                                            0.99982,
                                            0.17086,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.54277,
                                            1.0,
                                        ],
                                    ),
                                    (
                                        bone: "branch-6",
                                        weights: [
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                            0.0,
                                            0.00234,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "R_wing",
                    attachments: [
                        (
                            id: "R_wing",
                            name: "R_wing",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "R_wing",
                                region: None,
                                vertices: [
                                    (
                                        x: -185.8204856967925,
                                        y: 106.3316531326988,
                                    ),
                                    (
                                        x: -185.8204795843567,
                                        y: 268.3298495381089,
                                    ),
                                    (
                                        x: 34.18033782477954,
                                        y: 268.32917943753546,
                                    ),
                                    (
                                        x: 34.18033677693347,
                                        y: 106.32948862517948,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 0, 3),
                                    (1, 3, 2),
                                ],
                                bone_influences: [
                                    (
                                        bone: "body-top-control",
                                        weights: [
                                            0.3,
                                            0.3,
                                            0.88,
                                            0.88,
                                        ],
                                    ),
                                    (
                                        bone: "owl-base",
                                        weights: [
                                            0.7,
                                            0.7,
                                            0.12,
                                            0.12,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "L_wing",
                    attachments: [
                        (
                            id: "L_wing",
                            name: "L_wing",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "L_wing",
                                region: None,
                                vertices: [
                                    (
                                        x: -185.82165405592303,
                                        y: -259.6722994120935,
                                    ),
                                    (
                                        x: -185.82164785616675,
                                        y: -97.6741287723204,
                                    ),
                                    (
                                        x: 34.18014581360052,
                                        y: -97.67022031684418,
                                    ),
                                    (
                                        x: 34.18014502771587,
                                        y: -259.6699884261113,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 0, 3),
                                    (1, 3, 2),
                                ],
                                bone_influences: [
                                    (
                                        bone: "body-top-control",
                                        weights: [
                                            0.29,
                                            0.29,
                                            0.91,
                                            0.91,
                                        ],
                                    ),
                                    (
                                        bone: "owl-base",
                                        weights: [
                                            0.71,
                                            0.71,
                                            0.09,
                                            0.09,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "R_foot",
                    attachments: [
                        (
                            id: "R_foot",
                            name: "R_foot",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "R_foot",
                                region: None,
                                vertices: [
                                    (
                                        x: 70.89999999999999,
                                        y: -12.21,
                                    ),
                                    (
                                        x: -52.130000000000024,
                                        y: -47.540000000000006,
                                    ),
                                    (
                                        x: -78.35000000000002,
                                        y: 43.77,
                                    ),
                                    (
                                        x: 44.67999999999997,
                                        y: 79.10000000000001,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 3, 2),
                                    (1, 0, 3),
                                ],
                                bone_influences: [
                                    (
                                        bone: "branch-2",
                                        weights: [
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "L_foot",
                    attachments: [
                        (
                            id: "L_foot",
                            name: "L_foot",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "L_foot",
                                region: None,
                                vertices: [
                                    (
                                        x: 349.26,
                                        y: -29.249999999999996,
                                    ),
                                    (
                                        x: 221.65999999999997,
                                        y: -19.09,
                                    ),
                                    (
                                        x: 229.21,
                                        y: 75.61000000000001,
                                    ),
                                    (
                                        x: 356.80999999999995,
                                        y: 65.45,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 3, 2),
                                    (1, 0, 3),
                                ],
                                bone_influences: [
                                    (
                                        bone: "branch-2",
                                        weights: [
                                            1.0,
                                            1.0,
                                            1.0,
                                            1.0,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "head-base",
                    attachments: [
                        (
                            id: "head-base",
                            name: "head-base",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "head-base",
                                region: None,
                                vertices: [
                                    (
                                        x: -302.2827186767867,
                                        y: 36.12437282678735,
                                    ),
                                    (
                                        x: -237.629796705222,
                                        y: -41.172111996299975,
                                    ),
                                    (
                                        x: -143.17236123932994,
                                        y: -113.51381606349996,
                                    ),
                                    (
                                        x: -62.274534257784,
                                        y: -127.60528646479996,
                                    ),
                                    (
                                        x: 61.01346419999999,
                                        y: -127.85219167019996,
                                    ),
                                    (
                                        x: 158.14949403927,
                                        y: -114.59502533029996,
                                    ),
                                    (
                                        x: 247.189465687462,
                                        y: -57.67086391749996,
                                    ),
                                    (
                                        x: 294.728844026572,
                                        y: 40.01668846359996,
                                    ),
                                    (
                                        x: 294.712048622298,
                                        y: 87.52606972610005,
                                    ),
                                    (
                                        x: 294.7225148816119,
                                        y: 153.44947834220005,
                                    ),
                                    (
                                        x: 280.7509907800747,
                                        y: 175.27191373601266,
                                    ),
                                    (
                                        x: 227.89390110283605,
                                        y: 252.35869681760005,
                                    ),
                                    (
                                        x: 165.149732527626,
                                        y: 321.49510234469994,
                                    ),
                                    (
                                        x: 135.48235056531595,
                                        y: 333.4005230501999,
                                    ),
                                    (
                                        x: 102.392350565316,
                                        y: 333.4005230501999,
                                    ),
                                    (
                                        x: 84.13963396531601,
                                        y: 291.2105230502,
                                    ),
                                    (
                                        x: 40.779876645529995,
                                        y: 259.5672932535001,
                                    ),
                                    (
                                        x: 0.8499217564819999,
                                        y: 257.46636135790015,
                                    ),
                                    (
                                        x: -45.93931964606201,
                                        y: 262.3599592411001,
                                    ),
                                    (
                                        x: -95.000355686652,
                                        y: 290.3752656806,
                                    ),
                                    (
                                        x: -113.250366034684,
                                        y: 333.4005230501999,
                                    ),
                                    (
                                        x: -142.92036603468398,
                                        y: 333.40052305020004,
                                    ),
                                    (
                                        x: -154.33036603468403,
                                        y: 300.3405230502001,
                                    ),
                                    (
                                        x: -227.35021282183,
                                        y: 261.49253926150004,
                                    ),
                                    (
                                        x: -295.81031212521,
                                        y: 160.4404375505,
                                    ),
                                    (
                                        x: -161.59376410000002,
                                        y: 182.5739062498,
                                    ),
                                    (
                                        x: 169.0779099,
                                        y: 183.98481467780005,
                                    ),
                                    (
                                        x: 173.52033339999997,
                                        y: -2.3433158953999964,
                                    ),
                                    (
                                        x: -162.0023555,
                                        y: -4.190369021000038,
                                    ),
                                    (
                                        x: -2.6964297999999993,
                                        y: -17.360456775600028,
                                    ),
                                    (
                                        x: -0.7368076999999998,
                                        y: 197.56029815059992,
                                    ),
                                    (
                                        x: -3.414852,
                                        y: -78.31066278799997,
                                    ),
                                    (
                                        x: -69.49587280000001,
                                        y: -68.64875432159994,
                                    ),
                                    (
                                        x: 55.67352259999999,
                                        y: -73.16798404059998,
                                    ),
                                    (
                                        x: -48.282765199999986,
                                        y: -14.284210914400036,
                                    ),
                                    (
                                        x: 39.581157399999995,
                                        y: -10.934023039400016,
                                    ),
                                    (
                                        x: -2.4860618,
                                        y: -43.825984079600005,
                                    ),
                                    (
                                        x: -27.2490326,
                                        y: 157.07163885060004,
                                    ),
                                    (
                                        x: 31.954375399999996,
                                        y: 160.19530441880005,
                                    ),
                                    (
                                        x: -2.3638891999999996,
                                        y: 92.30519475760002,
                                    ),
                                    (
                                        x: 86.08797320000001,
                                        y: 213.98144795079995,
                                    ),
                                    (
                                        x: -70.20600239999999,
                                        y: 206.98573898720008,
                                    ),
                                    (
                                        x: -103.1286768,
                                        y: 220.73538239039988,
                                    ),
                                    (
                                        x: 120.59334411786,
                                        y: 242.9800452134001,
                                    ),
                                    (
                                        x: 133.19967683958396,
                                        y: 289.0531416048,
                                    ),
                                    (
                                        x: -128.09010841180398,
                                        y: 263.4273447862,
                                    ),
                                    (
                                        x: -59.700905000000006,
                                        y: 231.70517505500004,
                                    ),
                                    (
                                        x: 1.8785182,
                                        y: 230.8256580558001,
                                    ),
                                    (
                                        x: 60.050631,
                                        y: 228.66048503900004,
                                    ),
                                    (
                                        x: 101.25132774147,
                                        y: 268.52109939650006,
                                    ),
                                    (
                                        x: -95.000082986366,
                                        y: 260.7561069522999,
                                    ),
                                    (
                                        x: 228.6116244,
                                        y: 93.72415468360003,
                                    ),
                                    (
                                        x: 214.81584519999996,
                                        y: 31.59883067440001,
                                    ),
                                    (
                                        x: 209.10739839999997,
                                        y: 151.44323408960005,
                                    ),
                                    (
                                        x: -226.67617861889877,
                                        y: 86.21434794498725,
                                    ),
                                    (
                                        x: -214.09243639604804,
                                        y: 148.73462784380007,
                                    ),
                                    (
                                        x: -201.619298,
                                        y: 18.869441438000024,
                                    ),
                                    (
                                        x: -94.3442594,
                                        y: 185.29870600140003,
                                    ),
                                    (
                                        x: 89.09039099999998,
                                        y: 182.459935002,
                                    ),
                                    (
                                        x: 57.2684322,
                                        y: 190.8043531218,
                                    ),
                                    (
                                        x: -50.9886442,
                                        y: 189.88685425019992,
                                    ),
                                    (
                                        x: -124.3329106,
                                        y: 80.14848426859999,
                                    ),
                                    (
                                        x: 125.1737202,
                                        y: 88.25532999379993,
                                    ),
                                    (
                                        x: -35.923480399999995,
                                        y: 26.877163271200004,
                                    ),
                                    (
                                        x: 39.4286116,
                                        y: 24.275245600399955,
                                    ),
                                    (
                                        x: 191.184819159578,
                                        y: 213.1659689239,
                                    ),
                                    (
                                        x: 241.40388425864117,
                                        y: 156.06705908078726,
                                    ),
                                    (
                                        x: 258.58431804838,
                                        y: 92.80522072720004,
                                    ),
                                    (
                                        x: 245.94778959999996,
                                        y: 8.972285882399945,
                                    ),
                                    (
                                        x: -188.6024734,
                                        y: 217.8326582354,
                                    ),
                                    (
                                        x: -246.923530937622,
                                        y: 155.09885217890002,
                                    ),
                                    (
                                        x: -258.406487490452,
                                        y: 74.48899897339999,
                                    ),
                                    (
                                        x: -215.05579740000005,
                                        y: -4.437907120599959,
                                    ),
                                    (
                                        x: -179.77161419999996,
                                        y: -48.387005679799984,
                                    ),
                                    (
                                        x: -135.55184119999998,
                                        y: -63.698086842799995,
                                    ),
                                    (
                                        x: 173.86403237971396,
                                        y: -58.27454941529999,
                                    ),
                                    (
                                        x: 109.7293618,
                                        y: -64.65322433579999,
                                    ),
                                    (
                                        x: 209.2655644,
                                        y: -24.1521134564,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 0.0,
                                        y: 0.6282132,
                                    ),
                                    (
                                        x: 0.10827192,
                                        y: 0.8087513,
                                    ),
                                    (
                                        x: 0.2669033,
                                        y: 0.9652174,
                                    ),
                                    (
                                        x: 0.4026001,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.6090122,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.7714662,
                                        y: 0.9652174,
                                    ),
                                    (
                                        x: 0.9205415,
                                        y: 0.8400445,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.6330276,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.5295194,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.3778674,
                                    ),
                                    (
                                        x: 0.9766218,
                                        y: 0.3356418,
                                    ),
                                    (
                                        x: 0.8880507,
                                        y: 0.1756649,
                                    ),
                                    (
                                        x: 0.7829334,
                                        y: 0.0312345,
                                    ),
                                    (
                                        x: 0.7332417,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.6778163,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.6472366,
                                        y: 0.08900672,
                                    ),
                                    (
                                        x: 0.5746102,
                                        y: 0.17085046,
                                    ),
                                    (
                                        x: 0.5077175,
                                        y: 0.17807204,
                                    ),
                                    (
                                        x: 0.4293573,
                                        y: 0.1660362,
                                    ),
                                    (
                                        x: 0.3471748,
                                        y: 0.09141385,
                                    ),
                                    (
                                        x: 0.3165952,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.2669034,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.24779123,
                                        y: 0.06974935,
                                    ),
                                    (
                                        x: 0.1254729,
                                        y: 0.16122186,
                                    ),
                                    (
                                        x: 0.01079949,
                                        y: 0.3682387,
                                    ),
                                    (
                                        x: 0.2363239,
                                        y: 0.34657395,
                                    ),
                                    (
                                        x: 0.7905783,
                                        y: 0.3465743,
                                    ),
                                    (
                                        x: 0.7982233,
                                        y: 0.7413503,
                                    ),
                                    (
                                        x: 0.2363238,
                                        y: 0.7461643,
                                    ),
                                    (
                                        x: 0.503895,
                                        y: 0.779865,
                                    ),
                                    (
                                        x: 0.5058064,
                                        y: 0.3152808,
                                    ),
                                    (
                                        x: 0.5019837,
                                        y: 0.9026308,
                                    ),
                                    (
                                        x: 0.3911328,
                                        y: 0.8809662,
                                    ),
                                    (
                                        x: 0.6008012,
                                        y: 0.890595,
                                    ),
                                    (
                                        x: 0.4274461,
                                        y: 0.7726435,
                                    ),
                                    (
                                        x: 0.5746102,
                                        y: 0.765422,
                                    ),
                                    (
                                        x: 0.503895,
                                        y: 0.8328228,
                                    ),
                                    (
                                        x: 0.4618483,
                                        y: 0.4043462,
                                    ),
                                    (
                                        x: 0.5612317,
                                        y: 0.3995318,
                                    ),
                                    (
                                        x: 0.503895,
                                        y: 0.5439621,
                                    ),
                                    (
                                        x: 0.6510592,
                                        y: 0.2791731,
                                    ),
                                    (
                                        x: 0.3892217,
                                        y: 0.2936163,
                                    ),
                                    (
                                        x: 0.3337964,
                                        y: 0.262323,
                                    ),
                                    (
                                        x: 0.7083959,
                                        y: 0.21417958,
                                    ),
                                    (
                                        x: 0.7294193,
                                        y: 0.09622826,
                                    ),
                                    (
                                        x: 0.2917495,
                                        y: 0.1636289,
                                    ),
                                    (
                                        x: 0.4064228,
                                        y: 0.2382512,
                                    ),
                                    (
                                        x: 0.5096289,
                                        y: 0.24065845,
                                    ),
                                    (
                                        x: 0.607101,
                                        y: 0.2454728,
                                    ),
                                    (
                                        x: 0.675905,
                                        y: 0.1467788,
                                    ),
                                    (
                                        x: 0.3471749,
                                        y: 0.17085037,
                                    ),
                                    (
                                        x: 0.8899619,
                                        y: 0.5343336,
                                    ),
                                    (
                                        x: 0.8670273,
                                        y: 0.666728,
                                    ),
                                    (
                                        x: 0.8574712,
                                        y: 0.4139749,
                                    ),
                                    (
                                        x: 0.1273843,
                                        y: 0.5463692,
                                    ),
                                    (
                                        x: 0.1484077,
                                        y: 0.4163818,
                                    ),
                                    (
                                        x: 0.16943114,
                                        y: 0.6932066,
                                    ),
                                    (
                                        x: 0.3490862,
                                        y: 0.3417597,
                                    ),
                                    (
                                        x: 0.6567929,
                                        y: 0.3513883,
                                    ),
                                    (
                                        x: 0.6032786,
                                        y: 0.332131,
                                    ),
                                    (
                                        x: 0.42171255,
                                        y: 0.332131,
                                    ),
                                    (
                                        x: 0.29939425,
                                        y: 0.5680338,
                                    ),
                                    (
                                        x: 0.717952,
                                        y: 0.555998,
                                    ),
                                    (
                                        x: 0.4484696,
                                        y: 0.6883925,
                                    ),
                                    (
                                        x: 0.5746102,
                                        y: 0.6932068,
                                    ),
                                    (
                                        x: 0.8268916,
                                        y: 0.2791732,
                                    ),
                                    (
                                        x: 0.9109853,
                                        y: 0.3971246,
                                    ),
                                    (
                                        x: 0.9396537,
                                        y: 0.5319264,
                                    ),
                                    (
                                        x: 0.9186302,
                                        y: 0.7100572,
                                    ),
                                    (
                                        x: 0.1904547,
                                        y: 0.2671372,
                                    ),
                                    (
                                        x: 0.09298227,
                                        y: 0.3947172,
                                    ),
                                    (
                                        x: 0.07387004,
                                        y: 0.5680337,
                                    ),
                                    (
                                        x: 0.14649643,
                                        y: 0.738943,
                                    ),
                                    (
                                        x: 0.20574434,
                                        y: 0.8328227,
                                    ),
                                    (
                                        x: 0.280282,
                                        y: 0.8689302,
                                    ),
                                    (
                                        x: 0.7982233,
                                        y: 0.8544875,
                                    ),
                                    (
                                        x: 0.6911948,
                                        y: 0.8713375,
                                    ),
                                    (
                                        x: 0.8574712,
                                        y: 0.7822723,
                                    ),
                                ],
                                triangles: [
                                    (3, 4, 31),
                                    (31, 4, 33),
                                    (4, 5, 76),
                                    (4, 76, 33),
                                    (3, 32, 2),
                                    (2, 32, 74),
                                    (3, 31, 32),
                                    (5, 6, 75),
                                    (5, 75, 76),
                                    (1, 2, 73),
                                    (2, 74, 73),
                                    (33, 76, 35),
                                    (32, 34, 74),
                                    (75, 27, 76),
                                    (73, 74, 28),
                                    (75, 6, 77),
                                    (76, 27, 35),
                                    (75, 77, 27),
                                    (77, 6, 68),
                                    (6, 7, 68),
                                    (1, 73, 72),
                                    (73, 28, 72),
                                    (1, 72, 0),
                                    (77, 68, 52),
                                    (77, 52, 27),
                                    (72, 28, 56),
                                    (28, 61, 56),
                                    (27, 52, 62),
                                    (72, 56, 0),
                                    (68, 7, 52),
                                    (67, 52, 7),
                                    (0, 56, 71),
                                    (71, 56, 54),
                                    (56, 61, 54),
                                    (61, 39, 37),
                                    (37, 57, 61),
                                    (37, 60, 57),
                                    (52, 67, 51),
                                    (52, 51, 62),
                                    (67, 7, 8),
                                    (0, 71, 24),
                                    (54, 61, 55),
                                    (55, 61, 25),
                                    (61, 57, 25),
                                    (71, 54, 70),
                                    (71, 70, 24),
                                    (62, 51, 53),
                                    (62, 53, 26),
                                    (62, 26, 58),
                                    (54, 55, 70),
                                    (38, 58, 59),
                                    (39, 38, 37),
                                    (67, 66, 51),
                                    (51, 66, 53),
                                    (67, 8, 66),
                                    (66, 8, 9),
                                    (25, 69, 55),
                                    (66, 65, 53),
                                    (37, 38, 30),
                                    (37, 30, 60),
                                    (38, 59, 30),
                                    (53, 65, 26),
                                    (66, 9, 10),
                                    (66, 10, 65),
                                    (55, 69, 70),
                                    (70, 69, 24),
                                    (24, 69, 23),
                                    (59, 58, 40),
                                    (58, 26, 40),
                                    (40, 26, 43),
                                    (26, 65, 43),
                                    (25, 57, 42),
                                    (25, 42, 69),
                                    (57, 60, 41),
                                    (57, 41, 42),
                                    (65, 10, 11),
                                    (59, 48, 30),
                                    (59, 40, 48),
                                    (48, 47, 30),
                                    (30, 46, 60),
                                    (60, 46, 41),
                                    (30, 47, 46),
                                    (47, 17, 18),
                                    (18, 46, 47),
                                    (41, 46, 42),
                                    (65, 11, 43),
                                    (40, 43, 48),
                                    (69, 42, 45),
                                    (69, 45, 23),
                                    (42, 46, 50),
                                    (42, 50, 45),
                                    (47, 48, 16),
                                    (48, 43, 49),
                                    (48, 49, 16),
                                    (47, 16, 17),
                                    (46, 18, 50),
                                    (43, 11, 44),
                                    (43, 44, 49),
                                    (44, 11, 12),
                                    (16, 49, 15),
                                    (18, 19, 50),
                                    (50, 19, 45),
                                    (23, 45, 22),
                                    (19, 20, 45),
                                    (21, 22, 45),
                                    (20, 21, 45),
                                    (49, 44, 15),
                                    (15, 44, 14),
                                    (44, 12, 13),
                                    (44, 13, 14),
                                    (31, 33, 36),
                                    (31, 36, 32),
                                    (36, 33, 35),
                                    (32, 36, 34),
                                    (74, 34, 28),
                                    (34, 36, 29),
                                    (36, 35, 29),
                                    (64, 29, 35),
                                    (29, 63, 34),
                                    (34, 63, 28),
                                    (29, 64, 63),
                                    (35, 27, 64),
                                    (28, 63, 61),
                                    (64, 27, 62),
                                    (63, 64, 39),
                                    (64, 62, 39),
                                    (63, 39, 61),
                                    (39, 62, 38),
                                    (38, 62, 58),
                                ],
                                bone_influences: [
                                    (
                                        bone: "control",
                                        weights: [
                                            0.014590145901459016,
                                            0.00559,
                                            0.145,
                                            0.2095,
                                            0.17617,
                                            0.08728,
                                            0.06344,
                                            0.00633,
                                            0.01595,
                                            0.00982,
                                            0.01808981910180898,
                                            0.00461,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.23917,
                                            0.36537,
                                            0.43659,
                                            0.47535,
                                            0.72626,
                                            0.25249,
                                            0.4798,
                                            0.42536,
                                            0.42901,
                                            0.69524,
                                            0.68899,
                                            0.60466,
                                            0.40749,
                                            0.48302,
                                            0.53404,
                                            0.19082,
                                            0.17688,
                                            0.08016,
                                            0.03256,
                                            0.0,
                                            0.0,
                                            0.04075,
                                            0.06407,
                                            0.07435,
                                            0.0,
                                            0.0,
                                            0.25194,
                                            0.30876,
                                            0.31184,
                                            0.2691826918269183,
                                            0.24851,
                                            0.2927,
                                            0.27831,
                                            0.4333,
                                            0.36297,
                                            0.28083,
                                            0.46719,
                                            0.68177,
                                            0.80548,
                                            0.77666,
                                            0.11792,
                                            0.11130111301113012,
                                            0.07223,
                                            0.12196,
                                            0.02441,
                                            0.09967,
                                            0.14162,
                                            0.14701,
                                            0.19633,
                                            0.35738,
                                            0.23906,
                                            0.37393,
                                            0.22094,
                                        ],
                                    ),
                                    (
                                        bone: "control-back",
                                        weights: [
                                            0.2632326323263233,
                                            0.05203,
                                            0.04545,
                                            0.00316,
                                            0.0,
                                            0.05645,
                                            0.11037,
                                            0.10522,
                                            0.14723,
                                            0.29562,
                                            0.2526474735252648,
                                            0.21686,
                                            0.19851,
                                            0.27166,
                                            0.27166,
                                            0.27166,
                                            0.09155,
                                            0.05807,
                                            0.07863,
                                            0.26398,
                                            0.27166,
                                            0.27166,
                                            0.27166,
                                            0.15795,
                                            0.23165,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0011,
                                            0.23984,
                                            0.08046,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.15345,
                                            0.06159,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.05011050110501106,
                                            0.02152,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.0,
                                            3e-5,
                                            0.02801028010280103,
                                            0.0013,
                                            0.0,
                                            0.0,
                                            0.07803,
                                            0.05098,
                                            0.0,
                                            0.0,
                                            0.0,
                                            0.00239,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                    (
                                        bone: "head",
                                        weights: [
                                            0.7221772217722178,
                                            0.94238,
                                            0.80955,
                                            0.78734,
                                            0.82383,
                                            0.85627,
                                            0.82619,
                                            0.88845,
                                            0.83682,
                                            0.69456,
                                            0.7292627073729263,
                                            0.77853,
                                            0.80149,
                                            0.72834,
                                            0.72834,
                                            0.72834,
                                            0.90845,
                                            0.94193,
                                            0.92137,
                                            0.73602,
                                            0.72834,
                                            0.72834,
                                            0.72834,
                                            0.84205,
                                            0.76835,
                                            0.76083,
                                            0.63463,
                                            0.56341,
                                            0.52465,
                                            0.27374,
                                            0.74751,
                                            0.5202,
                                            0.57464,
                                            0.57099,
                                            0.30476,
                                            0.31101,
                                            0.39534,
                                            0.59251,
                                            0.51698,
                                            0.46596,
                                            0.80918,
                                            0.82312,
                                            0.91984,
                                            0.96634,
                                            0.76016,
                                            0.91954,
                                            0.95925,
                                            0.93593,
                                            0.92565,
                                            0.84655,
                                            0.93841,
                                            0.74806,
                                            0.69124,
                                            0.68816,
                                            0.6807068070680707,
                                            0.72997,
                                            0.7073,
                                            0.72169,
                                            0.5667,
                                            0.63703,
                                            0.71917,
                                            0.53281,
                                            0.31823,
                                            0.19452,
                                            0.22334,
                                            0.88205,
                                            0.860688606886069,
                                            0.92647,
                                            0.87804,
                                            0.97559,
                                            0.8223,
                                            0.8074,
                                            0.85299,
                                            0.80367,
                                            0.64262,
                                            0.75855,
                                            0.62607,
                                            0.77906,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "R_eye-iris",
                    attachments: [
                        (
                            id: "R_eye-iris",
                            name: "R_eye-iris",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "R_eye-iris",
                                region: None,
                                vertices: [
                                    (
                                        x: -34.0,
                                        y: -123.30996999999996,
                                    ),
                                    (
                                        x: -213.0,
                                        y: -123.30997000000002,
                                    ),
                                    (
                                        x: -213.00000000000003,
                                        y: 47.69002999999992,
                                    ),
                                    (
                                        x: -34.0,
                                        y: 47.69002999999992,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 0, 3),
                                    (1, 3, 2),
                                ],
                                bone_influences: [
                                    (
                                        bone: "control",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                    (
                                        bone: "head",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "R_eye-pupil",
                    attachments: [
                        (
                            id: "R_eye-pupil",
                            name: "R_eye-pupil",
                            pivot: (
                                offset: (
                                    x: -123.5,
                                    y: -38.80826,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "R_eye-pupil",
                                region: None,
                                size: (
                                    x: 125.0,
                                    y: 119.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "R_eye-light",
                    attachments: [
                        (
                            id: "R_eye-light",
                            name: "R_eye-light",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "R_eye-light",
                                region: None,
                                vertices: [
                                    (
                                        x: -105.0,
                                        y: -27.309984999999983,
                                    ),
                                    (
                                        x: -146.99999999999997,
                                        y: -27.30998500000004,
                                    ),
                                    (
                                        x: -147.0,
                                        y: 11.69001499999996,
                                    ),
                                    (
                                        x: -105.0,
                                        y: 11.690015000000017,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 3, 2),
                                    (1, 0, 3),
                                ],
                                bone_influences: [
                                    (
                                        bone: "control",
                                        weights: [
                                            0.75,
                                            0.75,
                                            0.75,
                                            0.75,
                                        ],
                                    ),
                                    (
                                        bone: "head",
                                        weights: [
                                            0.25,
                                            0.25,
                                            0.25,
                                            0.25,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "L_eye-iris",
                    attachments: [
                        (
                            id: "L_eye-iris",
                            name: "L_eye-iris",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "L_eye-iris",
                                region: None,
                                vertices: [
                                    (
                                        x: 212.0,
                                        y: -123.30996999999996,
                                    ),
                                    (
                                        x: 32.99999999999999,
                                        y: -123.30996999999996,
                                    ),
                                    (
                                        x: 33.0,
                                        y: 47.69002999999998,
                                    ),
                                    (
                                        x: 211.99999999999997,
                                        y: 47.69002999999998,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 0, 3),
                                    (1, 3, 2),
                                ],
                                bone_influences: [
                                    (
                                        bone: "head",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                    (
                                        bone: "control",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "L_eye-pupil",
                    attachments: [
                        (
                            id: "L_eye-pupil",
                            name: "L_eye-pupil",
                            pivot: (
                                offset: (
                                    x: 122.5,
                                    y: -38.80823,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "L_eye-pupil",
                                region: None,
                                size: (
                                    x: 125.0,
                                    y: 119.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "L_eye-light",
                    attachments: [
                        (
                            id: "L_eye-light",
                            name: "L_eye-light",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "L_eye-light",
                                region: None,
                                vertices: [
                                    (
                                        x: 146.0,
                                        y: -27.309984999999983,
                                    ),
                                    (
                                        x: 104.0,
                                        y: -27.30998500000004,
                                    ),
                                    (
                                        x: 104.0,
                                        y: 11.69001499999996,
                                    ),
                                    (
                                        x: 145.99999999999997,
                                        y: 11.690015000000017,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 3, 2),
                                    (1, 0, 3),
                                ],
                                bone_influences: [
                                    (
                                        bone: "control",
                                        weights: [
                                            0.75,
                                            0.75,
                                            0.75,
                                            0.75,
                                        ],
                                    ),
                                    (
                                        bone: "head",
                                        weights: [
                                            0.25,
                                            0.25,
                                            0.25,
                                            0.25,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "R_eye-closed",
                    attachments: [
                        (
                            id: "R_eye-closed",
                            name: "R_eye-closed",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "R_eye-closed",
                                region: None,
                                vertices: [
                                    (
                                        x: -34.0,
                                        y: -123.30996999999996,
                                    ),
                                    (
                                        x: -213.0,
                                        y: -123.30997000000002,
                                    ),
                                    (
                                        x: -213.00000000000003,
                                        y: 47.69002999999992,
                                    ),
                                    (
                                        x: -34.0,
                                        y: 47.69002999999992,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 0, 3),
                                    (1, 3, 2),
                                ],
                                bone_influences: [
                                    (
                                        bone: "control",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                    (
                                        bone: "head",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "L_eye-closed",
                    attachments: [
                        (
                            id: "L_eye-closed",
                            name: "L_eye-closed",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "L_eye-closed",
                                region: None,
                                vertices: [
                                    (
                                        x: 212.0,
                                        y: -123.30996999999996,
                                    ),
                                    (
                                        x: 32.99999999999999,
                                        y: -123.30996999999996,
                                    ),
                                    (
                                        x: 33.0,
                                        y: 47.69002999999998,
                                    ),
                                    (
                                        x: 211.99999999999997,
                                        y: 47.69002999999998,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 3, 2),
                                    (1, 0, 3),
                                ],
                                bone_influences: [
                                    (
                                        bone: "head",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                    (
                                        bone: "control",
                                        weights: [
                                            0.5,
                                            0.5,
                                            0.5,
                                            0.5,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "beak-down",
                    attachments: [
                        (
                            id: "beak-down",
                            name: "beak-down",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "beak-down",
                                region: None,
                                vertices: [
                                    (
                                        x: 32.99999999999999,
                                        y: 17.349965800000007,
                                    ),
                                    (
                                        x: -40.0,
                                        y: 17.34996579999995,
                                    ),
                                    (
                                        x: -40.0,
                                        y: 96.3499658,
                                    ),
                                    (
                                        x: 32.99999999999999,
                                        y: 96.34996579999996,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 1.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.0,
                                    ),
                                ],
                                triangles: [
                                    (1, 3, 2),
                                    (1, 0, 3),
                                ],
                                bone_influences: [
                                    (
                                        bone: "head",
                                        weights: [
                                            0.43,
                                            0.43,
                                            0.43,
                                            0.43,
                                        ],
                                    ),
                                    (
                                        bone: "control",
                                        weights: [
                                            0.57,
                                            0.57,
                                            0.57,
                                            0.57,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "beak",
                    attachments: [
                        (
                            id: "beak",
                            name: "beak",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "mesh",
                                asset: "beak",
                                region: None,
                                vertices: [
                                    (
                                        x: -41.00000000000001,
                                        y: 59.889973000000055,
                                    ),
                                    (
                                        x: -22.64,
                                        y: 44.049961,
                                    ),
                                    (
                                        x: -11.079999999999998,
                                        y: 17.34995019999991,
                                    ),
                                    (
                                        x: -0.81,
                                        y: 17.349940000000004,
                                    ),
                                    (
                                        x: 11.170000000000002,
                                        y: 17.349950200000023,
                                    ),
                                    (
                                        x: 17.59,
                                        y: 44.90995319999996,
                                    ),
                                    (
                                        x: 36.0,
                                        y: 62.45997300000005,
                                    ),
                                    (
                                        x: 36.0,
                                        y: 82.14997300000005,
                                    ),
                                    (
                                        x: 15.45,
                                        y: 99.34997299999998,
                                    ),
                                    (
                                        x: -14.079999999999998,
                                        y: 99.34997299999998,
                                    ),
                                    (
                                        x: -41.0,
                                        y: 82.14997300000005,
                                    ),
                                    (
                                        x: -6.369999999999999,
                                        y: 76.57993999999997,
                                    ),
                                    (
                                        x: -2.09,
                                        y: 44.47994,
                                    ),
                                ],
                                uvs: [
                                    (
                                        x: 0.0,
                                        y: 0.4812462,
                                    ),
                                    (
                                        x: 0.23847164,
                                        y: 0.6743685,
                                    ),
                                    (
                                        x: 0.38854975,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.5219523,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.6775887,
                                        y: 1.0,
                                    ),
                                    (
                                        x: 0.7609653,
                                        y: 0.6639292,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.4499296,
                                    ),
                                    (
                                        x: 1.0,
                                        y: 0.20983177,
                                    ),
                                    (
                                        x: 0.7331729,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.3496406,
                                        y: 0.0,
                                    ),
                                    (
                                        x: 0.0,
                                        y: 0.20983177,
                                    ),
                                    (
                                        x: 0.4496928,
                                        y: 0.2776852,
                                    ),
                                    (
                                        x: 0.505277,
                                        y: 0.6691488,
                                    ),
                                ],
                                triangles: [
                                    (5, 12, 4),
                                    (2, 3, 12),
                                    (4, 12, 3),
                                    (2, 12, 1),
                                    (12, 11, 1),
                                    (1, 11, 0),
                                    (12, 5, 11),
                                    (5, 6, 11),
                                    (0, 11, 10),
                                    (6, 7, 11),
                                    (11, 7, 8),
                                    (10, 11, 9),
                                    (11, 8, 9),
                                ],
                                bone_influences: [
                                    (
                                        bone: "control",
                                        weights: [
                                            0.45,
                                            0.65,
                                            0.83,
                                            1.0,
                                            0.83,
                                            0.78,
                                            0.45,
                                            0.45,
                                            0.45,
                                            0.45,
                                            0.45,
                                            1.0,
                                            1.0,
                                        ],
                                    ),
                                    (
                                        bone: "head",
                                        weights: [
                                            0.55,
                                            0.35,
                                            0.17,
                                            0.0,
                                            0.17,
                                            0.22,
                                            0.55,
                                            0.55,
                                            0.55,
                                            0.55,
                                            0.55,
                                            0.0,
                                            0.0,
                                        ],
                                    ),
                                ],
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-7",
                    attachments: [
                        (
                            id: "leaf-7",
                            name: "leaf-7",
                            pivot: (
                                offset: (
                                    x: 83.06853,
                                    y: -8.641876,
                                ),
                                rotation_rad: -1.0135001302624929,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-7",
                                region: None,
                                size: (
                                    x: 108.0,
                                    y: 172.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-6",
                    attachments: [
                        (
                            id: "leaf-6",
                            name: "leaf-6",
                            pivot: (
                                offset: (
                                    x: 107.7756,
                                    y: 6.607635,
                                ),
                                rotation_rad: -1.9195675656160256,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-6",
                                region: None,
                                size: (
                                    x: 176.0,
                                    y: 231.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-5",
                    attachments: [
                        (
                            id: "leaf-5",
                            name: "leaf-5",
                            pivot: (
                                offset: (
                                    x: 89.18252,
                                    y: 24.79834,
                                ),
                                rotation_rad: -1.4157992209788866,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-5",
                                region: None,
                                size: (
                                    x: 106.0,
                                    y: 211.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-4",
                    attachments: [
                        (
                            id: "leaf-4",
                            name: "leaf-4",
                            pivot: (
                                offset: (
                                    x: 70.16498,
                                    y: -4.788223,
                                ),
                                rotation_rad: 3.040670734922473,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-4",
                                region: None,
                                size: (
                                    x: 178.0,
                                    y: 98.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-3",
                    attachments: [
                        (
                            id: "leaf-3",
                            name: "leaf-3",
                            pivot: (
                                offset: (
                                    x: 115.8072,
                                    y: 28.411095,
                                ),
                                rotation_rad: 0.5685240741434086,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-3",
                                region: None,
                                size: (
                                    x: 263.0,
                                    y: 154.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-2",
                    attachments: [
                        (
                            id: "leaf-2",
                            name: "leaf-2",
                            pivot: (
                                offset: (
                                    x: 84.31493,
                                    y: 7.558594,
                                ),
                                rotation_rad: 1.1361264399088389,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-2",
                                region: None,
                                size: (
                                    x: 130.0,
                                    y: 189.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "leaf-1",
                    attachments: [
                        (
                            id: "leaf-1",
                            name: "leaf-1",
                            pivot: (
                                offset: (
                                    x: 93.08068,
                                    y: -14.895996,
                                ),
                                rotation_rad: -1.5146752646970187,
                            ),
                            kind: (
                                kind: "image",
                                asset: "leaf-1",
                                region: None,
                                size: (
                                    x: 152.0,
                                    y: 202.0,
                                ),
                            ),
                        ),
                    ],
                ),
            ],
        ),
    ],
    default_skin: "owl",
    constraints: [],
    layers: [
        (
            id: "art",
            name: "Art",
            visible: true,
            locked: false,
            mask: None,
        ),
    ],
    masks: [],
    clips: [
        (
            id: "blink",
            name: "Blink",
            duration_s: 5.233333,
            looping: true,
            mask: None,
            transform_tracks: [],
            attachment_tracks: [
                (
                    slot: "L_eye-closed",
                    keys: [
                        (
                            time_s: 0.4666667,
                            attachment: Some("L_eye-closed"),
                        ),
                        (
                            time_s: 0.5333333,
                            attachment: None,
                        ),
                        (
                            time_s: 1.8333334,
                            attachment: Some("L_eye-closed"),
                        ),
                        (
                            time_s: 1.9333333,
                            attachment: None,
                        ),
                    ],
                ),
                (
                    slot: "R_eye-closed",
                    keys: [
                        (
                            time_s: 0.4666667,
                            attachment: Some("R_eye-closed"),
                        ),
                        (
                            time_s: 0.5333333,
                            attachment: None,
                        ),
                        (
                            time_s: 1.8333334,
                            attachment: Some("R_eye-closed"),
                        ),
                        (
                            time_s: 1.9,
                            attachment: None,
                        ),
                        (
                            time_s: 5.233333,
                            attachment: None,
                        ),
                    ],
                ),
            ],
            draw_order_tracks: [],
            events: [],
        ),
        (
            id: "down",
            name: "Down",
            duration_s: 1.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "branch-1",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.4189754324665192,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "branch-2",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.3951332574998957,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 70.73437000000001,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [],
                ),
                (
                    node: "head",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -152.36156,
                                y: 4.9598629999999995,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.6126842550226994,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "owl-base",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 139.89552397,
                                y: 53.576052,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [],
                ),
                (
                    node: "tail-feathers",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 7.2005718,
                                y: 300.77212000000003,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -0.9239963,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            mesh_deform_tracks: [
                (
                    attachment: "beak",
                    geometry: (
                        vertices: [
                            (
                                x: -41.00000000000001,
                                y: 59.889973000000055,
                            ),
                            (
                                x: -22.64,
                                y: 44.049961,
                            ),
                            (
                                x: -11.079999999999998,
                                y: 17.34995019999991,
                            ),
                            (
                                x: -0.81,
                                y: 17.349940000000004,
                            ),
                            (
                                x: 11.170000000000002,
                                y: 17.349950200000023,
                            ),
                            (
                                x: 17.59,
                                y: 44.90995319999996,
                            ),
                            (
                                x: 36.0,
                                y: 62.45997300000005,
                            ),
                            (
                                x: 36.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: 15.45,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -14.079999999999998,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -41.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: -6.369999999999999,
                                y: 76.57993999999997,
                            ),
                            (
                                x: -2.09,
                                y: 44.47994,
                            ),
                        ],
                        triangles: [
                            (5, 12, 4),
                            (2, 3, 12),
                            (4, 12, 3),
                            (2, 12, 1),
                            (12, 11, 1),
                            (1, 11, 0),
                            (12, 5, 11),
                            (5, 6, 11),
                            (0, 11, 10),
                            (6, 7, 11),
                            (11, 7, 8),
                            (10, 11, 9),
                            (11, 8, 9),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -1.3347401050000005,
                                        y: -19.61826625,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -1.334740285,
                                        y: -19.61825125,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -1.334740447,
                                        y: -19.61823775,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.3347406,
                                        y: -19.618225,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: -1.334740447,
                                        y: -19.61823775,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: -1.3347404019999998,
                                        y: -19.6182415,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: -1.3347401050000005,
                                        y: -19.61826625,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: -1.3347401050000005,
                                        y: -19.61826625,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: -1.3347401050000005,
                                        y: -19.61826625,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: -1.3347401050000005,
                                        y: -19.61826625,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: -1.3347401050000005,
                                        y: -19.61826625,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: -1.3347406,
                                        y: -19.618225,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -1.3347406,
                                        y: -19.618225,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "beak-down",
                    geometry: (
                        vertices: [
                            (
                                x: 32.99999999999999,
                                y: 17.349965800000007,
                            ),
                            (
                                x: -40.0,
                                y: 17.34996579999995,
                            ),
                            (
                                x: -40.0,
                                y: 96.3499658,
                            ),
                            (
                                x: 32.99999999999999,
                                y: 96.34996579999996,
                            ),
                        ],
                        triangles: [
                            (1, 3, 2),
                            (1, 0, 3),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -0.6589575830000001,
                                        y: -9.685780359999995,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -0.6589575830000001,
                                        y: -9.685780359999995,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -1.37500817,
                                        y: -20.21026223,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.37500817,
                                        y: -20.21026223,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "head-base",
                    geometry: (
                        vertices: [
                            (
                                x: -302.2827186767867,
                                y: 36.12437282678735,
                            ),
                            (
                                x: -237.629796705222,
                                y: -41.172111996299975,
                            ),
                            (
                                x: -143.17236123932994,
                                y: -113.51381606349996,
                            ),
                            (
                                x: -62.274534257784,
                                y: -127.60528646479996,
                            ),
                            (
                                x: 61.01346419999999,
                                y: -127.85219167019996,
                            ),
                            (
                                x: 158.14949403927,
                                y: -114.59502533029996,
                            ),
                            (
                                x: 247.189465687462,
                                y: -57.67086391749996,
                            ),
                            (
                                x: 294.728844026572,
                                y: 40.01668846359996,
                            ),
                            (
                                x: 294.712048622298,
                                y: 87.52606972610005,
                            ),
                            (
                                x: 294.7225148816119,
                                y: 153.44947834220005,
                            ),
                            (
                                x: 280.7509907800747,
                                y: 175.27191373601266,
                            ),
                            (
                                x: 227.89390110283605,
                                y: 252.35869681760005,
                            ),
                            (
                                x: 165.149732527626,
                                y: 321.49510234469994,
                            ),
                            (
                                x: 135.48235056531595,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 102.392350565316,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 84.13963396531601,
                                y: 291.2105230502,
                            ),
                            (
                                x: 40.779876645529995,
                                y: 259.5672932535001,
                            ),
                            (
                                x: 0.8499217564819999,
                                y: 257.46636135790015,
                            ),
                            (
                                x: -45.93931964606201,
                                y: 262.3599592411001,
                            ),
                            (
                                x: -95.000355686652,
                                y: 290.3752656806,
                            ),
                            (
                                x: -113.250366034684,
                                y: 333.4005230501999,
                            ),
                            (
                                x: -142.92036603468398,
                                y: 333.40052305020004,
                            ),
                            (
                                x: -154.33036603468403,
                                y: 300.3405230502001,
                            ),
                            (
                                x: -227.35021282183,
                                y: 261.49253926150004,
                            ),
                            (
                                x: -295.81031212521,
                                y: 160.4404375505,
                            ),
                            (
                                x: -161.59376410000002,
                                y: 182.5739062498,
                            ),
                            (
                                x: 169.0779099,
                                y: 183.98481467780005,
                            ),
                            (
                                x: 173.52033339999997,
                                y: -2.3433158953999964,
                            ),
                            (
                                x: -162.0023555,
                                y: -4.190369021000038,
                            ),
                            (
                                x: -2.6964297999999993,
                                y: -17.360456775600028,
                            ),
                            (
                                x: -0.7368076999999998,
                                y: 197.56029815059992,
                            ),
                            (
                                x: -3.414852,
                                y: -78.31066278799997,
                            ),
                            (
                                x: -69.49587280000001,
                                y: -68.64875432159994,
                            ),
                            (
                                x: 55.67352259999999,
                                y: -73.16798404059998,
                            ),
                            (
                                x: -48.282765199999986,
                                y: -14.284210914400036,
                            ),
                            (
                                x: 39.581157399999995,
                                y: -10.934023039400016,
                            ),
                            (
                                x: -2.4860618,
                                y: -43.825984079600005,
                            ),
                            (
                                x: -27.2490326,
                                y: 157.07163885060004,
                            ),
                            (
                                x: 31.954375399999996,
                                y: 160.19530441880005,
                            ),
                            (
                                x: -2.3638891999999996,
                                y: 92.30519475760002,
                            ),
                            (
                                x: 86.08797320000001,
                                y: 213.98144795079995,
                            ),
                            (
                                x: -70.20600239999999,
                                y: 206.98573898720008,
                            ),
                            (
                                x: -103.1286768,
                                y: 220.73538239039988,
                            ),
                            (
                                x: 120.59334411786,
                                y: 242.9800452134001,
                            ),
                            (
                                x: 133.19967683958396,
                                y: 289.0531416048,
                            ),
                            (
                                x: -128.09010841180398,
                                y: 263.4273447862,
                            ),
                            (
                                x: -59.700905000000006,
                                y: 231.70517505500004,
                            ),
                            (
                                x: 1.8785182,
                                y: 230.8256580558001,
                            ),
                            (
                                x: 60.050631,
                                y: 228.66048503900004,
                            ),
                            (
                                x: 101.25132774147,
                                y: 268.52109939650006,
                            ),
                            (
                                x: -95.000082986366,
                                y: 260.7561069522999,
                            ),
                            (
                                x: 228.6116244,
                                y: 93.72415468360003,
                            ),
                            (
                                x: 214.81584519999996,
                                y: 31.59883067440001,
                            ),
                            (
                                x: 209.10739839999997,
                                y: 151.44323408960005,
                            ),
                            (
                                x: -226.67617861889877,
                                y: 86.21434794498725,
                            ),
                            (
                                x: -214.09243639604804,
                                y: 148.73462784380007,
                            ),
                            (
                                x: -201.619298,
                                y: 18.869441438000024,
                            ),
                            (
                                x: -94.3442594,
                                y: 185.29870600140003,
                            ),
                            (
                                x: 89.09039099999998,
                                y: 182.459935002,
                            ),
                            (
                                x: 57.2684322,
                                y: 190.8043531218,
                            ),
                            (
                                x: -50.9886442,
                                y: 189.88685425019992,
                            ),
                            (
                                x: -124.3329106,
                                y: 80.14848426859999,
                            ),
                            (
                                x: 125.1737202,
                                y: 88.25532999379993,
                            ),
                            (
                                x: -35.923480399999995,
                                y: 26.877163271200004,
                            ),
                            (
                                x: 39.4286116,
                                y: 24.275245600399955,
                            ),
                            (
                                x: 191.184819159578,
                                y: 213.1659689239,
                            ),
                            (
                                x: 241.40388425864117,
                                y: 156.06705908078726,
                            ),
                            (
                                x: 258.58431804838,
                                y: 92.80522072720004,
                            ),
                            (
                                x: 245.94778959999996,
                                y: 8.972285882399945,
                            ),
                            (
                                x: -188.6024734,
                                y: 217.8326582354,
                            ),
                            (
                                x: -246.923530937622,
                                y: 155.09885217890002,
                            ),
                            (
                                x: -258.406487490452,
                                y: 74.48899897339999,
                            ),
                            (
                                x: -215.05579740000005,
                                y: -4.437907120599959,
                            ),
                            (
                                x: -179.77161419999996,
                                y: -48.387005679799984,
                            ),
                            (
                                x: -135.55184119999998,
                                y: -63.698086842799995,
                            ),
                            (
                                x: 173.86403237971396,
                                y: -58.27454941529999,
                            ),
                            (
                                x: 109.7293618,
                                y: -64.65322433579999,
                            ),
                            (
                                x: 209.2655644,
                                y: -24.1521134564,
                            ),
                        ],
                        triangles: [
                            (3, 4, 31),
                            (31, 4, 33),
                            (4, 5, 76),
                            (4, 76, 33),
                            (3, 32, 2),
                            (2, 32, 74),
                            (3, 31, 32),
                            (5, 6, 75),
                            (5, 75, 76),
                            (1, 2, 73),
                            (2, 74, 73),
                            (33, 76, 35),
                            (32, 34, 74),
                            (75, 27, 76),
                            (73, 74, 28),
                            (75, 6, 77),
                            (76, 27, 35),
                            (75, 77, 27),
                            (77, 6, 68),
                            (6, 7, 68),
                            (1, 73, 72),
                            (73, 28, 72),
                            (1, 72, 0),
                            (77, 68, 52),
                            (77, 52, 27),
                            (72, 28, 56),
                            (28, 61, 56),
                            (27, 52, 62),
                            (72, 56, 0),
                            (68, 7, 52),
                            (67, 52, 7),
                            (0, 56, 71),
                            (71, 56, 54),
                            (56, 61, 54),
                            (61, 39, 37),
                            (37, 57, 61),
                            (37, 60, 57),
                            (52, 67, 51),
                            (52, 51, 62),
                            (67, 7, 8),
                            (0, 71, 24),
                            (54, 61, 55),
                            (55, 61, 25),
                            (61, 57, 25),
                            (71, 54, 70),
                            (71, 70, 24),
                            (62, 51, 53),
                            (62, 53, 26),
                            (62, 26, 58),
                            (54, 55, 70),
                            (38, 58, 59),
                            (39, 38, 37),
                            (67, 66, 51),
                            (51, 66, 53),
                            (67, 8, 66),
                            (66, 8, 9),
                            (25, 69, 55),
                            (66, 65, 53),
                            (37, 38, 30),
                            (37, 30, 60),
                            (38, 59, 30),
                            (53, 65, 26),
                            (66, 9, 10),
                            (66, 10, 65),
                            (55, 69, 70),
                            (70, 69, 24),
                            (24, 69, 23),
                            (59, 58, 40),
                            (58, 26, 40),
                            (40, 26, 43),
                            (26, 65, 43),
                            (25, 57, 42),
                            (25, 42, 69),
                            (57, 60, 41),
                            (57, 41, 42),
                            (65, 10, 11),
                            (59, 48, 30),
                            (59, 40, 48),
                            (48, 47, 30),
                            (30, 46, 60),
                            (60, 46, 41),
                            (30, 47, 46),
                            (47, 17, 18),
                            (18, 46, 47),
                            (41, 46, 42),
                            (65, 11, 43),
                            (40, 43, 48),
                            (69, 42, 45),
                            (69, 45, 23),
                            (42, 46, 50),
                            (42, 50, 45),
                            (47, 48, 16),
                            (48, 43, 49),
                            (48, 49, 16),
                            (47, 16, 17),
                            (46, 18, 50),
                            (43, 11, 44),
                            (43, 44, 49),
                            (44, 11, 12),
                            (16, 49, 15),
                            (18, 19, 50),
                            (50, 19, 45),
                            (23, 45, 22),
                            (19, 20, 45),
                            (21, 22, 45),
                            (20, 21, 45),
                            (49, 44, 15),
                            (15, 44, 14),
                            (44, 12, 13),
                            (44, 13, 14),
                            (31, 33, 36),
                            (31, 36, 32),
                            (36, 33, 35),
                            (32, 36, 34),
                            (74, 34, 28),
                            (34, 36, 29),
                            (36, 35, 29),
                            (64, 29, 35),
                            (29, 63, 34),
                            (34, 63, 28),
                            (29, 64, 63),
                            (35, 27, 64),
                            (28, 63, 61),
                            (64, 27, 62),
                            (63, 64, 39),
                            (64, 62, 39),
                            (63, 39, 61),
                            (39, 62, 38),
                            (38, 62, 58),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 1.729510786001,
                                        y: 25.42036610854,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 1.7295267787260002,
                                        y: 25.42062327158,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 1.729524992015,
                                        y: 25.4206233637,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 1.7295239024220002,
                                        y: 25.420623955760004,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: 1.7295242978750005,
                                        y: 25.420624,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: 1.729525787215,
                                        y: 25.420623209699997,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: 1.729526446479,
                                        y: 25.42062245482,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: 1.729527125849,
                                        y: 25.42062252692,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: 1.729527287066,
                                        y: 25.42062193878,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: 1.729528357904,
                                        y: 25.42061986132,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: 1.7295452618950002,
                                        y: 25.42087466914,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: 1.729527895337,
                                        y: 25.42062096396,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: 1.729527830017,
                                        y: 25.42062122086,
                                    ),
                                ),
                                (
                                    vertex: 13,
                                    offset: (
                                        x: 1.729528320122,
                                        y: 25.42062019676,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: 1.729528320122,
                                        y: 25.42062019676,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: 1.729528320122,
                                        y: 25.42062019676,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: 1.729527113385,
                                        y: 25.4206227183,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: 1.729526889069,
                                        y: 25.42062318702,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: 1.7295270268210003,
                                        y: 25.42062289918,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: 1.729528268666,
                                        y: 25.42062030428,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: 1.729528320122,
                                        y: 25.42062019676,
                                    ),
                                ),
                                (
                                    vertex: 21,
                                    offset: (
                                        x: 1.729528320122,
                                        y: 25.42062019676,
                                    ),
                                ),
                                (
                                    vertex: 22,
                                    offset: (
                                        x: 1.729528320122,
                                        y: 25.42062019676,
                                    ),
                                ),
                                (
                                    vertex: 23,
                                    offset: (
                                        x: 1.729527558265,
                                        y: 25.4206217887,
                                    ),
                                ),
                                (
                                    vertex: 24,
                                    offset: (
                                        x: 1.729528052055,
                                        y: 25.420620756899996,
                                    ),
                                ),
                                (
                                    vertex: 25,
                                    offset: (
                                        x: -0.629254606407,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 26,
                                    offset: (
                                        x: -0.629254240427,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 31,
                                    offset: (
                                        x: 0.94336767372,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 32,
                                    offset: (
                                        x: 0.943368141904,
                                        y: 13.865738000000002,
                                    ),
                                ),
                                (
                                    vertex: 33,
                                    offset: (
                                        x: 0.943368110514,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 37,
                                    offset: (
                                        x: -0.629254118279,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 38,
                                    offset: (
                                        x: -0.629253899242,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 53,
                                    offset: (
                                        x: -0.629254395664,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 55,
                                    offset: (
                                        x: -0.6292543727290001,
                                        y: -9.24887133424,
                                    ),
                                ),
                                (
                                    vertex: 57,
                                    offset: (
                                        x: -0.629254492901,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 58,
                                    offset: (
                                        x: -0.62925404343,
                                        y: -9.24887,
                                    ),
                                ),
                                (
                                    vertex: 68,
                                    offset: (
                                        x: 0.943370751144,
                                        y: 13.865738000000002,
                                    ),
                                ),
                                (
                                    vertex: 72,
                                    offset: (
                                        x: 0.943370535714,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 73,
                                    offset: (
                                        x: 0.943370111562,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 74,
                                    offset: (
                                        x: 0.943368726532,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 75,
                                    offset: (
                                        x: 0.943369735002,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 76,
                                    offset: (
                                        x: 0.943368584202,
                                        y: 13.865738,
                                    ),
                                ),
                                (
                                    vertex: 77,
                                    offset: (
                                        x: 0.943369899916,
                                        y: 13.865738,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            events: [],
        ),
        (
            id: "idle",
            name: "Idle",
            duration_s: 6.666666,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "body-top-control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -6.0917604999999995,
                                y: 246.291294,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5666666,
                            value: (
                                x: -3.850984,
                                y: 227.5667,
                            ),
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: (
                                x: -3.850984,
                                y: 227.5667,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.4666667,
                            value: (
                                x: -6.695951,
                                y: 245.292774,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9,
                            value: (
                                x: -7.278053,
                                y: 256.204304,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8,
                            value: (
                                x: -3.850984,
                                y: 227.5667,
                            ),
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.966667,
                            value: (
                                x: -3.850984,
                                y: 227.5667,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6333334,
                            value: (
                                x: -6.695951,
                                y: 245.292774,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.1,
                            value: (
                                x: -7.278053,
                                y: 256.204304,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.966666,
                            value: (
                                x: -3.850984,
                                y: 227.5667,
                            ),
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 5.233333,
                            value: (
                                x: -3.850984,
                                y: 227.5667,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.9,
                            value: (
                                x: -6.695951,
                                y: 245.292774,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.366667,
                            value: (
                                x: -7.278053,
                                y: 256.204304,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: (
                                x: -6.0917604999999995,
                                y: 246.291294,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.614885438095376,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "branch-1",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -579.3006,
                                y: -239.1146,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.4830111438431707,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "branch-2",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 487.0425,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.52548592611652,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 2.033333,
                            value: -0.52548592611652,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: -0.5133433762478836,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: -0.52548592611652,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.9,
                            value: -0.5294333299553727,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: -0.52548592611652,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "branch-3",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 391.4483,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.5262534213905823,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.833333,
                            value: 0.5018901609224832,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: 0.5262534213905823,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "branch-4",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 231.51292,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.6691165619144147,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.7666666,
                            value: 0.6484064902462378,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8666667,
                            value: 0.6691165619144147,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "branch-5",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 158.83353,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.4706954060000565,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 1.1,
                            value: -0.4706954060000565,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9,
                            value: -0.4719771862746966,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: -0.4706954060000565,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.666666,
                            value: -0.4459553725796831,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: -0.4706954060000565,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "branch-6",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -79.95209,
                                y: -20.15433,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.2004275111449636,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 126.65994,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "control-back",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.7386526,
                                y: 75.80997,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "head",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 51.00058,
                                y: 0.328029,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: 31.59054,
                                y: 0.328029,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: (
                                x: 51.00058,
                                y: 0.328029,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666666,
                            value: (
                                x: 31.59054,
                                y: 0.328029,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: (
                                x: 51.00058,
                                y: 0.328029,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.5707963267948966,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-1",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 81.7837,
                                y: 61.0114,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.0316641208538482,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666667,
                            value: 0.9601870760382714,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.3333334,
                            value: 1.0316641208538482,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.9601870760382714,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 1.0316641208538482,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.333333,
                            value: 0.9601870760382714,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 1.0316641208538482,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666666,
                            value: 0.9601870760382714,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.333333,
                            value: 1.0316641208538482,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.0,
                            value: 0.9601870760382714,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: 1.0316641208538482,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-2",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 116.86362,
                                y: -14.043976,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.33393539889878,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333,
                            value: -1.2981968415844063,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -1.369673676960473,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666,
                            value: -1.2981968415844063,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: -1.369673676960473,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: -1.2981968415844063,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: -1.369673676960473,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: -1.2981968415844063,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.0,
                            value: -1.369673676960473,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.666666,
                            value: -1.2981968415844063,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.333333,
                            value: -1.369673676960473,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: -1.33393539889878,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-3",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -15.263748,
                                y: 6.373443,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.122165847928109,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333,
                            value: -1.0864272906137356,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666667,
                            value: -1.050688733299362,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.3333334,
                            value: -1.122165847928109,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: -1.050688733299362,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: -1.122165847928109,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.333333,
                            value: -1.050688733299362,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: -1.122165847928109,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666666,
                            value: -1.050688733299362,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.333333,
                            value: -1.122165847928109,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.0,
                            value: -1.050688733299362,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: -1.122165847928109,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-4",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 110.9916,
                                y: 4.180542,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.302736120082932,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333,
                            value: 1.3384746773973055,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 1.2669975627685583,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666,
                            value: 1.3384746773973055,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 1.2669975627685583,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 1.3384746773973055,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 1.2669975627685583,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 1.3384746773973055,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.0,
                            value: 1.2669975627685583,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.666666,
                            value: 1.3384746773973055,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.333333,
                            value: 1.2669975627685583,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: 1.302736120082932,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-5",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 82.96435,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.676447756350893,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333,
                            value: 0.7121863136652665,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.6407091990365196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666,
                            value: 0.7121863136652665,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 0.6407091990365196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 0.7121863136652665,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 0.6407091990365196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 0.7121863136652665,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.0,
                            value: 0.6407091990365196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.666666,
                            value: 0.7121863136652665,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.333333,
                            value: 0.6407091990365196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: 0.676447756350893,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-6",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 105.48727,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.05594968647329508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333,
                            value: -0.020211162320177372,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666667,
                            value: 0.015527410702159404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.3333334,
                            value: -0.05594968647329508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 0.015527410702159404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: -0.05594968647329508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.333333,
                            value: 0.015527410702159404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: -0.05594968647329508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666666,
                            value: 0.015527410702159404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.333333,
                            value: -0.05594968647329508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.0,
                            value: 0.015527410702159404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: -0.05594968647329508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "leaf-7",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 214.6189,
                                y: 12.993065,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.4947505181167404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333,
                            value: 0.5304891085923698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.4590119939636227,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.6666666,
                            value: 0.5304891085923698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 0.4590119939636227,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 0.5304891085923698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 0.4590119939636227,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 0.5304891085923698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.0,
                            value: 0.4590119939636227,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.666666,
                            value: 0.5304891085923698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.333333,
                            value: 0.4590119939636227,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: 0.4947505181167404,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "owl-base",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 139.7697,
                                y: 56.42808,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "root",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "tail-feathers",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -0.4635892,
                                y: -20.62048,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.1,
                            value: (
                                x: -1.7557973999999998,
                                y: 1.1952739999999975,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.233333,
                            value: (
                                x: -0.4635892,
                                y: -20.62048,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.266667,
                            value: (
                                x: -0.4635892,
                                y: 9.36185,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.733333,
                            value: (
                                x: -0.4635892,
                                y: -11.81483,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 6.666666,
                            value: (
                                x: -0.4635892,
                                y: -20.62048,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.53555708199958,
                            interpolation: (
                                mode: "stepped",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: -1.53555708199958,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.333333,
                            value: -1.3459835550782833,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.4,
                            value: -1.7669246646148609,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.466667,
                            value: -1.313555965894759,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.533333,
                            value: -1.8173783633788327,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6333334,
                            value: -1.5417461347188823,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8,
                            value: -1.53555708199958,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            events: [],
        ),
        (
            id: "left",
            name: "Left",
            duration_s: 1.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "body-top-control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 17.187836,
                                y: 289.71929,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.682215475888459,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "branch-2",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.8220206688914331,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "branch-4",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.5309771550111049,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "branch-6",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.8736613835329788,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 65.25348,
                                y: 126.65994,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.8215906,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "head",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 48.810608,
                                y: -151.194601,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.322864016235155,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "owl-base",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 154.622025,
                                y: 57.0833267,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.03908956329826384,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "tail-feathers",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -173.4170392,
                                y: 45.04509,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 0.7417483,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            mesh_deform_tracks: [
                (
                    attachment: "beak",
                    geometry: (
                        vertices: [
                            (
                                x: -41.00000000000001,
                                y: 59.889973000000055,
                            ),
                            (
                                x: -22.64,
                                y: 44.049961,
                            ),
                            (
                                x: -11.079999999999998,
                                y: 17.34995019999991,
                            ),
                            (
                                x: -0.81,
                                y: 17.349940000000004,
                            ),
                            (
                                x: 11.170000000000002,
                                y: 17.349950200000023,
                            ),
                            (
                                x: 17.59,
                                y: 44.90995319999996,
                            ),
                            (
                                x: 36.0,
                                y: 62.45997300000005,
                            ),
                            (
                                x: 36.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: 15.45,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -14.079999999999998,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -41.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: -6.369999999999999,
                                y: 76.57993999999997,
                            ),
                            (
                                x: -2.09,
                                y: 44.47994,
                            ),
                        ],
                        triangles: [
                            (5, 12, 4),
                            (2, 3, 12),
                            (4, 12, 3),
                            (2, 12, 1),
                            (12, 11, 1),
                            (1, 11, 0),
                            (12, 5, 11),
                            (5, 6, 11),
                            (0, 11, 10),
                            (6, 7, 11),
                            (11, 7, 8),
                            (10, 11, 9),
                            (11, 8, 9),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 16.438483750000003,
                                        y: 0.922187825,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 33.0366555,
                                        y: 4.275944249999999,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 30.209780709999997,
                                        y: 0.922043172,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 22.309723,
                                        y: 0.9220886,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: 24.93178779,
                                        y: 1.4805978489999998,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: 22.08766308,
                                        y: 1.480830652,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: 24.41560135,
                                        y: 2.04000703,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: 16.438483750000003,
                                        y: 0.922187825,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: 16.438483750000003,
                                        y: 0.922187825,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: 16.438483750000003,
                                        y: 0.922187825,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: 16.438483750000003,
                                        y: 0.922187825,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: 10.646187,
                                        y: -0.8656311000000001,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: 17.864469999999997,
                                        y: 1.199402,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "beak-down",
                    geometry: (
                        vertices: [
                            (
                                x: 32.99999999999999,
                                y: 17.349965800000007,
                            ),
                            (
                                x: -40.0,
                                y: 17.34996579999995,
                            ),
                            (
                                x: -40.0,
                                y: 96.3499658,
                            ),
                            (
                                x: 32.99999999999999,
                                y: 96.34996579999996,
                            ),
                        ],
                        triangles: [
                            (1, 3, 2),
                            (1, 0, 3),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -1.84372326,
                                        y: 1.327527424,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 9.4637986,
                                        y: 0.7686239489999999,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 9.4637986,
                                        y: 0.7686239489999999,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -5.612841509999999,
                                        y: 0.7683108479999998,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "body",
                    geometry: (
                        vertices: [
                            (
                                x: -76.99999127761296,
                                y: -83.77999755569459,
                            ),
                            (
                                x: 106.53007745189632,
                                y: -75.68011400350807,
                            ),
                            (
                                x: 186.97,
                                y: -9.149999999999991,
                            ),
                            (
                                x: 250.850657983381,
                                y: 73.62129105541433,
                            ),
                            (
                                x: 246.12587316635833,
                                y: 180.76913202409105,
                            ),
                            (
                                x: 206.23113615856937,
                                y: 253.25099266459225,
                            ),
                            (
                                x: 93.8101916594952,
                                y: 316.13716950764814,
                            ),
                            (
                                x: -123.9080310627031,
                                y: 306.53194204093774,
                            ),
                            (
                                x: -204.2301912584649,
                                y: 237.42460030732468,
                            ),
                            (
                                x: -249.9441914498958,
                                y: 171.44716879455586,
                            ),
                            (
                                x: -244.31162352044703,
                                y: 43.77989498082432,
                            ),
                            (
                                x: -177.6,
                                y: -29.799999999999997,
                            ),
                            (
                                x: -2.37257369585541,
                                y: 166.3821520424327,
                            ),
                            (
                                x: 0.21064384480120069,
                                y: 4.312213924678247,
                            ),
                            (
                                x: -132.46999999999997,
                                y: 8.740000000000009,
                            ),
                            (
                                x: -135.54146779717146,
                                y: 155.93384452809065,
                            ),
                            (
                                x: -7.836374060891108,
                                y: 264.35679603225503,
                            ),
                            (
                                x: 131.03999999999996,
                                y: 15.800000000000004,
                            ),
                            (
                                x: 119.6490066195412,
                                y: 170.6236299205022,
                            ),
                            (
                                x: 104.32717064889948,
                                y: 259.03521373609476,
                            ),
                            (
                                x: -131.68355290484746,
                                y: 249.76407207841112,
                            ),
                        ],
                        triangles: [
                            (18, 5, 19),
                            (15, 20, 8),
                            (18, 4, 5),
                            (9, 15, 8),
                            (15, 12, 20),
                            (12, 19, 16),
                            (20, 12, 16),
                            (12, 18, 19),
                            (10, 15, 9),
                            (12, 15, 14),
                            (17, 18, 12),
                            (16, 6, 7),
                            (20, 16, 7),
                            (16, 19, 6),
                            (5, 6, 19),
                            (20, 7, 8),
                            (18, 3, 4),
                            (13, 12, 14),
                            (17, 3, 18),
                            (2, 3, 17),
                            (11, 14, 10),
                            (0, 13, 14),
                            (11, 0, 14),
                            (1, 17, 13),
                            (1, 2, 17),
                            (0, 1, 13),
                            (17, 12, 13),
                            (14, 15, 10),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 4,
                                    offset: (
                                        x: 5.82629306972773,
                                        y: 5.314669574579842,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: 119.2662565525429,
                                        y: 13.42586066780423,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: 77.71072145286458,
                                        y: 11.953654925971328,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: 5.427747533809171,
                                        y: 0.9701500849044504,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: 88.63558773933329,
                                        y: 3.910384240891025,
                                    ),
                                ),
                                (
                                    vertex: 13,
                                    offset: (
                                        x: 88.63561826092591,
                                        y: 3.910293789136395,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: 88.63563,
                                        y: 3.910258999999999,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: 109.10195114599856,
                                        y: 6.88863610225061,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: 88.63558304370366,
                                        y: 3.9103981565455825,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: 88.63563,
                                        y: 3.910258999999999,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: 102.20744068937653,
                                        y: 9.268562712853624,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: 88.63558304370366,
                                        y: 3.9103981565455825,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: 142.60985899232102,
                                        y: -4.06434646204308,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "head-base",
                    geometry: (
                        vertices: [
                            (
                                x: -302.2827186767867,
                                y: 36.12437282678735,
                            ),
                            (
                                x: -237.629796705222,
                                y: -41.172111996299975,
                            ),
                            (
                                x: -143.17236123932994,
                                y: -113.51381606349996,
                            ),
                            (
                                x: -62.274534257784,
                                y: -127.60528646479996,
                            ),
                            (
                                x: 61.01346419999999,
                                y: -127.85219167019996,
                            ),
                            (
                                x: 158.14949403927,
                                y: -114.59502533029996,
                            ),
                            (
                                x: 247.189465687462,
                                y: -57.67086391749996,
                            ),
                            (
                                x: 294.728844026572,
                                y: 40.01668846359996,
                            ),
                            (
                                x: 294.712048622298,
                                y: 87.52606972610005,
                            ),
                            (
                                x: 294.7225148816119,
                                y: 153.44947834220005,
                            ),
                            (
                                x: 280.7509907800747,
                                y: 175.27191373601266,
                            ),
                            (
                                x: 227.89390110283605,
                                y: 252.35869681760005,
                            ),
                            (
                                x: 165.149732527626,
                                y: 321.49510234469994,
                            ),
                            (
                                x: 135.48235056531595,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 102.392350565316,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 84.13963396531601,
                                y: 291.2105230502,
                            ),
                            (
                                x: 40.779876645529995,
                                y: 259.5672932535001,
                            ),
                            (
                                x: 0.8499217564819999,
                                y: 257.46636135790015,
                            ),
                            (
                                x: -45.93931964606201,
                                y: 262.3599592411001,
                            ),
                            (
                                x: -95.000355686652,
                                y: 290.3752656806,
                            ),
                            (
                                x: -113.250366034684,
                                y: 333.4005230501999,
                            ),
                            (
                                x: -142.92036603468398,
                                y: 333.40052305020004,
                            ),
                            (
                                x: -154.33036603468403,
                                y: 300.3405230502001,
                            ),
                            (
                                x: -227.35021282183,
                                y: 261.49253926150004,
                            ),
                            (
                                x: -295.81031212521,
                                y: 160.4404375505,
                            ),
                            (
                                x: -161.59376410000002,
                                y: 182.5739062498,
                            ),
                            (
                                x: 169.0779099,
                                y: 183.98481467780005,
                            ),
                            (
                                x: 173.52033339999997,
                                y: -2.3433158953999964,
                            ),
                            (
                                x: -162.0023555,
                                y: -4.190369021000038,
                            ),
                            (
                                x: -2.6964297999999993,
                                y: -17.360456775600028,
                            ),
                            (
                                x: -0.7368076999999998,
                                y: 197.56029815059992,
                            ),
                            (
                                x: -3.414852,
                                y: -78.31066278799997,
                            ),
                            (
                                x: -69.49587280000001,
                                y: -68.64875432159994,
                            ),
                            (
                                x: 55.67352259999999,
                                y: -73.16798404059998,
                            ),
                            (
                                x: -48.282765199999986,
                                y: -14.284210914400036,
                            ),
                            (
                                x: 39.581157399999995,
                                y: -10.934023039400016,
                            ),
                            (
                                x: -2.4860618,
                                y: -43.825984079600005,
                            ),
                            (
                                x: -27.2490326,
                                y: 157.07163885060004,
                            ),
                            (
                                x: 31.954375399999996,
                                y: 160.19530441880005,
                            ),
                            (
                                x: -2.3638891999999996,
                                y: 92.30519475760002,
                            ),
                            (
                                x: 86.08797320000001,
                                y: 213.98144795079995,
                            ),
                            (
                                x: -70.20600239999999,
                                y: 206.98573898720008,
                            ),
                            (
                                x: -103.1286768,
                                y: 220.73538239039988,
                            ),
                            (
                                x: 120.59334411786,
                                y: 242.9800452134001,
                            ),
                            (
                                x: 133.19967683958396,
                                y: 289.0531416048,
                            ),
                            (
                                x: -128.09010841180398,
                                y: 263.4273447862,
                            ),
                            (
                                x: -59.700905000000006,
                                y: 231.70517505500004,
                            ),
                            (
                                x: 1.8785182,
                                y: 230.8256580558001,
                            ),
                            (
                                x: 60.050631,
                                y: 228.66048503900004,
                            ),
                            (
                                x: 101.25132774147,
                                y: 268.52109939650006,
                            ),
                            (
                                x: -95.000082986366,
                                y: 260.7561069522999,
                            ),
                            (
                                x: 228.6116244,
                                y: 93.72415468360003,
                            ),
                            (
                                x: 214.81584519999996,
                                y: 31.59883067440001,
                            ),
                            (
                                x: 209.10739839999997,
                                y: 151.44323408960005,
                            ),
                            (
                                x: -226.67617861889877,
                                y: 86.21434794498725,
                            ),
                            (
                                x: -214.09243639604804,
                                y: 148.73462784380007,
                            ),
                            (
                                x: -201.619298,
                                y: 18.869441438000024,
                            ),
                            (
                                x: -94.3442594,
                                y: 185.29870600140003,
                            ),
                            (
                                x: 89.09039099999998,
                                y: 182.459935002,
                            ),
                            (
                                x: 57.2684322,
                                y: 190.8043531218,
                            ),
                            (
                                x: -50.9886442,
                                y: 189.88685425019992,
                            ),
                            (
                                x: -124.3329106,
                                y: 80.14848426859999,
                            ),
                            (
                                x: 125.1737202,
                                y: 88.25532999379993,
                            ),
                            (
                                x: -35.923480399999995,
                                y: 26.877163271200004,
                            ),
                            (
                                x: 39.4286116,
                                y: 24.275245600399955,
                            ),
                            (
                                x: 191.184819159578,
                                y: 213.1659689239,
                            ),
                            (
                                x: 241.40388425864117,
                                y: 156.06705908078726,
                            ),
                            (
                                x: 258.58431804838,
                                y: 92.80522072720004,
                            ),
                            (
                                x: 245.94778959999996,
                                y: 8.972285882399945,
                            ),
                            (
                                x: -188.6024734,
                                y: 217.8326582354,
                            ),
                            (
                                x: -246.923530937622,
                                y: 155.09885217890002,
                            ),
                            (
                                x: -258.406487490452,
                                y: 74.48899897339999,
                            ),
                            (
                                x: -215.05579740000005,
                                y: -4.437907120599959,
                            ),
                            (
                                x: -179.77161419999996,
                                y: -48.387005679799984,
                            ),
                            (
                                x: -135.55184119999998,
                                y: -63.698086842799995,
                            ),
                            (
                                x: 173.86403237971396,
                                y: -58.27454941529999,
                            ),
                            (
                                x: 109.7293618,
                                y: -64.65322433579999,
                            ),
                            (
                                x: 209.2655644,
                                y: -24.1521134564,
                            ),
                        ],
                        triangles: [
                            (3, 4, 31),
                            (31, 4, 33),
                            (4, 5, 76),
                            (4, 76, 33),
                            (3, 32, 2),
                            (2, 32, 74),
                            (3, 31, 32),
                            (5, 6, 75),
                            (5, 75, 76),
                            (1, 2, 73),
                            (2, 74, 73),
                            (33, 76, 35),
                            (32, 34, 74),
                            (75, 27, 76),
                            (73, 74, 28),
                            (75, 6, 77),
                            (76, 27, 35),
                            (75, 77, 27),
                            (77, 6, 68),
                            (6, 7, 68),
                            (1, 73, 72),
                            (73, 28, 72),
                            (1, 72, 0),
                            (77, 68, 52),
                            (77, 52, 27),
                            (72, 28, 56),
                            (28, 61, 56),
                            (27, 52, 62),
                            (72, 56, 0),
                            (68, 7, 52),
                            (67, 52, 7),
                            (0, 56, 71),
                            (71, 56, 54),
                            (56, 61, 54),
                            (61, 39, 37),
                            (37, 57, 61),
                            (37, 60, 57),
                            (52, 67, 51),
                            (52, 51, 62),
                            (67, 7, 8),
                            (0, 71, 24),
                            (54, 61, 55),
                            (55, 61, 25),
                            (61, 57, 25),
                            (71, 54, 70),
                            (71, 70, 24),
                            (62, 51, 53),
                            (62, 53, 26),
                            (62, 26, 58),
                            (54, 55, 70),
                            (38, 58, 59),
                            (39, 38, 37),
                            (67, 66, 51),
                            (51, 66, 53),
                            (67, 8, 66),
                            (66, 8, 9),
                            (25, 69, 55),
                            (66, 65, 53),
                            (37, 38, 30),
                            (37, 30, 60),
                            (38, 59, 30),
                            (53, 65, 26),
                            (66, 9, 10),
                            (66, 10, 65),
                            (55, 69, 70),
                            (70, 69, 24),
                            (24, 69, 23),
                            (59, 58, 40),
                            (58, 26, 40),
                            (40, 26, 43),
                            (26, 65, 43),
                            (25, 57, 42),
                            (25, 42, 69),
                            (57, 60, 41),
                            (57, 41, 42),
                            (65, 10, 11),
                            (59, 48, 30),
                            (59, 40, 48),
                            (48, 47, 30),
                            (30, 46, 60),
                            (60, 46, 41),
                            (30, 47, 46),
                            (47, 17, 18),
                            (18, 46, 47),
                            (41, 46, 42),
                            (65, 11, 43),
                            (40, 43, 48),
                            (69, 42, 45),
                            (69, 45, 23),
                            (42, 46, 50),
                            (42, 50, 45),
                            (47, 48, 16),
                            (48, 43, 49),
                            (48, 49, 16),
                            (47, 16, 17),
                            (46, 18, 50),
                            (43, 11, 44),
                            (43, 44, 49),
                            (44, 11, 12),
                            (16, 49, 15),
                            (18, 19, 50),
                            (50, 19, 45),
                            (23, 45, 22),
                            (19, 20, 45),
                            (21, 22, 45),
                            (20, 21, 45),
                            (49, 44, 15),
                            (15, 44, 14),
                            (44, 12, 13),
                            (44, 13, 14),
                            (31, 33, 36),
                            (31, 36, 32),
                            (36, 33, 35),
                            (32, 36, 34),
                            (74, 34, 28),
                            (34, 36, 29),
                            (36, 35, 29),
                            (64, 29, 35),
                            (29, 63, 34),
                            (34, 63, 28),
                            (29, 64, 63),
                            (35, 27, 64),
                            (28, 63, 61),
                            (64, 27, 62),
                            (63, 64, 39),
                            (64, 62, 39),
                            (63, 39, 61),
                            (39, 62, 38),
                            (38, 62, 58),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -17.770122356150004,
                                        y: -3.1167602994999996e-5,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -17.735698600350002,
                                        y: -1.1941528495e-5,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -18.271981201800003,
                                        y: -0.00030975342249999995,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -18.52010366814,
                                        y: -0.00044754028975,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: -18.39189022749,
                                        y: -0.000376339727185,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: -18.049943022960004,
                                        y: -0.00018645019803999993,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: -34.20217314640001,
                                        y: -1.4622112364079998,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: -33.78378668150001,
                                        y: -1.4621083984309995,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: -33.85425598370001,
                                        y: -1.4621257211649998,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: -33.8093239226,
                                        y: -1.462114682874,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: -33.8702541094,
                                        y: -1.462144195633,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: -33.771168116300004,
                                        y: -1.462105301227,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -17.714180943040002,
                                        y: 2.1175823681357513e-22,
                                    ),
                                ),
                                (
                                    vertex: 13,
                                    offset: (
                                        x: -17.714173920640004,
                                        y: 6.3527471044072535e-22,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: -17.714173920640004,
                                        y: 6.3527471044072535e-22,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: -17.714173920640004,
                                        y: 6.3527471044072535e-22,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: -17.7141912112,
                                        y: 0.0,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: -17.714194425280002,
                                        y: 2.1175823681357513e-22,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: -17.714192451520002,
                                        y: 2.1175823681357513e-22,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: -17.71417465792,
                                        y: 2.1175823681357513e-22,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: -17.714173920640004,
                                        y: 6.3527471044072535e-22,
                                    ),
                                ),
                                (
                                    vertex: 21,
                                    offset: (
                                        x: -17.714173920640004,
                                        y: 6.3527471044072535e-22,
                                    ),
                                ),
                                (
                                    vertex: 22,
                                    offset: (
                                        x: -17.714173920640004,
                                        y: 6.3527471044072535e-22,
                                    ),
                                ),
                                (
                                    vertex: 23,
                                    offset: (
                                        x: -17.7141848368,
                                        y: 2.1175823681357513e-22,
                                    ),
                                ),
                                (
                                    vertex: 24,
                                    offset: (
                                        x: -17.714177761600002,
                                        y: 4.235164736271503e-22,
                                    ),
                                ),
                                (
                                    vertex: 25,
                                    offset: (
                                        x: 17.72062048468,
                                        y: 1.5372640574789995,
                                    ),
                                ),
                                (
                                    vertex: 28,
                                    offset: (
                                        x: 12.025356547999996,
                                        y: 0.9949510622199996,
                                    ),
                                ),
                                (
                                    vertex: 31,
                                    offset: (
                                        x: -3.7243006261999994,
                                        y: -0.00042462765406,
                                    ),
                                ),
                                (
                                    vertex: 32,
                                    offset: (
                                        x: -3.68442501384,
                                        y: -0.00037644772599199994,
                                    ),
                                ),
                                (
                                    vertex: 33,
                                    offset: (
                                        x: -3.68709852569,
                                        y: -0.000379678011397,
                                    ),
                                ),
                                (
                                    vertex: 37,
                                    offset: (
                                        x: 8.628919413960002,
                                        y: 0.723506239864,
                                    ),
                                ),
                                (
                                    vertex: 43,
                                    offset: (
                                        x: -9.75507391122,
                                        y: -0.968027232296,
                                    ),
                                ),
                                (
                                    vertex: 44,
                                    offset: (
                                        x: -3.3728537255199993,
                                        y: 0.0,
                                    ),
                                ),
                                (
                                    vertex: 45,
                                    offset: (
                                        x: -6.142144816079998,
                                        y: -7.385071000000001,
                                    ),
                                ),
                                (
                                    vertex: 46,
                                    offset: (
                                        x: -3.40271011175,
                                        y: -3.6064145275e-5,
                                    ),
                                ),
                                (
                                    vertex: 47,
                                    offset: (
                                        x: -3.41979128883,
                                        y: -5.6702571479e-5,
                                    ),
                                ),
                                (
                                    vertex: 48,
                                    offset: (
                                        x: -3.4273210701499996,
                                        y: -6.5800471195e-5,
                                    ),
                                ),
                                (
                                    vertex: 49,
                                    offset: (
                                        x: -3.372856705975,
                                        y: 0.0,
                                    ),
                                ),
                                (
                                    vertex: 50,
                                    offset: (
                                        x: -3.3728598751449996,
                                        y: 5.293955920339377e-23,
                                    ),
                                ),
                                (
                                    vertex: 54,
                                    offset: (
                                        x: 17.830245041780003,
                                        y: 1.5372642522659998,
                                    ),
                                ),
                                (
                                    vertex: 55,
                                    offset: (
                                        x: 17.754791828760002,
                                        y: 1.537268902137,
                                    ),
                                ),
                                (
                                    vertex: 56,
                                    offset: (
                                        x: 17.916454850800005,
                                        y: 1.53729182349,
                                    ),
                                ),
                                (
                                    vertex: 57,
                                    offset: (
                                        x: 21.016286913790005,
                                        y: 1.808521033408,
                                    ),
                                ),
                                (
                                    vertex: 61,
                                    offset: (
                                        x: 48.02401384309999,
                                        y: 3.978977761984,
                                    ),
                                ),
                                (
                                    vertex: 65,
                                    offset: (
                                        x: -14.3406492186,
                                        y: -0.9680696911519998,
                                    ),
                                ),
                                (
                                    vertex: 66,
                                    offset: (
                                        x: -14.3204063667,
                                        y: -0.968058798549,
                                    ),
                                ),
                                (
                                    vertex: 67,
                                    offset: (
                                        x: -14.2019364345,
                                        y: -0.9680613253129998,
                                    ),
                                ),
                                (
                                    vertex: 68,
                                    offset: (
                                        x: -14.4272199672,
                                        y: -0.974783513508,
                                    ),
                                ),
                                (
                                    vertex: 69,
                                    offset: (
                                        x: -3.3907415682899993,
                                        y: -2.1603086777e-5,
                                    ),
                                ),
                                (
                                    vertex: 70,
                                    offset: (
                                        x: -3.445864493195,
                                        y: -8.820891679899996e-5,
                                    ),
                                ),
                                (
                                    vertex: 71,
                                    offset: (
                                        x: -3.4765925009699994,
                                        y: -0.00012533507371399998,
                                    ),
                                ),
                                (
                                    vertex: 72,
                                    offset: (
                                        x: -3.4805422676899993,
                                        y: -0.00013010527599699996,
                                    ),
                                ),
                                (
                                    vertex: 73,
                                    offset: (
                                        x: -3.5166676387699995,
                                        y: -0.000173753954401,
                                    ),
                                ),
                                (
                                    vertex: 74,
                                    offset: (
                                        x: -3.634631771219999,
                                        y: -0.000316284766586,
                                    ),
                                ),
                                (
                                    vertex: 75,
                                    offset: (
                                        x: -14.7084237768,
                                        y: -0.968091871886,
                                    ),
                                ),
                                (
                                    vertex: 76,
                                    offset: (
                                        x: -3.64675413317,
                                        y: -0.00033093167712099997,
                                    ),
                                ),
                                (
                                    vertex: 77,
                                    offset: (
                                        x: -14.653412793,
                                        y: -0.968088554114,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_eye-closed",
                    geometry: (
                        vertices: [
                            (
                                x: 212.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 32.99999999999999,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 33.0,
                                y: 47.69002999999998,
                            ),
                            (
                                x: 211.99999999999997,
                                y: 47.69002999999998,
                            ),
                        ],
                        triangles: [
                            (1, 3, 2),
                            (1, 0, 3),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -7.447838,
                                        y: -0.0008087157999999999,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 10.6397245,
                                        y: -0.0029754639999999997,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 10.6397705,
                                        y: -0.00294494625,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -7.447838,
                                        y: -0.0003814697,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_eye-iris",
                    geometry: (
                        vertices: [
                            (
                                x: 212.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 32.99999999999999,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 33.0,
                                y: 47.69002999999998,
                            ),
                            (
                                x: 211.99999999999997,
                                y: 47.69002999999998,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -7.447931999999999,
                                        y: -0.0007781982499999999,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 10.6397135,
                                        y: -0.0029754637999999996,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 10.6397135,
                                        y: -0.0029754637999999996,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -7.447932,
                                        y: -0.0002593994,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_wing",
                    geometry: (
                        vertices: [
                            (
                                x: -185.82165405592303,
                                y: -259.6722994120935,
                            ),
                            (
                                x: -185.82164785616675,
                                y: -97.6741287723204,
                            ),
                            (
                                x: 34.18014581360052,
                                y: -97.67022031684418,
                            ),
                            (
                                x: 34.18014502771587,
                                y: -259.6699884261113,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 7.482655440282945,
                                        y: 8.551542544331857,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 9.620464471264633,
                                        y: -106.8939400873554,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -2.138004068817663,
                                        y: -98.34243929974863,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -35.30846819468861,
                                        y: -13.00829947314628,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_eye-closed",
                    geometry: (
                        vertices: [
                            (
                                x: -34.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: -213.0,
                                y: -123.30997000000002,
                            ),
                            (
                                x: -213.00000000000003,
                                y: 47.69002999999992,
                            ),
                            (
                                x: -34.0,
                                y: 47.69002999999992,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 7.447792,
                                        y: -0.000793457,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 7.447792,
                                        y: -0.000793457,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 7.447807499999999,
                                        y: -0.0008544921999999997,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 7.4477615,
                                        y: -0.0004272460999999999,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_eye-iris",
                    geometry: (
                        vertices: [
                            (
                                x: -34.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: -213.0,
                                y: -123.30997000000002,
                            ),
                            (
                                x: -213.00000000000003,
                                y: 47.69002999999992,
                            ),
                            (
                                x: -34.0,
                                y: 47.69002999999992,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 7.4477555,
                                        y: -0.0008239746,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 7.4477555,
                                        y: -0.0008239746,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 7.4477555,
                                        y: -0.0008239746,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 7.4477555,
                                        y: -0.0005493164,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_wing",
                    geometry: (
                        vertices: [
                            (
                                x: -185.8204856967925,
                                y: 106.3316531326988,
                            ),
                            (
                                x: -185.8204795843567,
                                y: 268.3298495381089,
                            ),
                            (
                                x: 34.18033782477954,
                                y: 268.32917943753546,
                            ),
                            (
                                x: 34.18033677693347,
                                y: 106.32948862517948,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 10.689455231724756,
                                        y: -151.78924244511836,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 13.008347947797589,
                                        y: -11.150160389207034,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.5296361805801644,
                                        y: -91.3204279111756,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            events: [],
        ),
        (
            id: "right",
            name: "Right",
            duration_s: 1.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "body-top-control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -48.057734,
                                y: 225.616398,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.4662681390139356,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "branch-2",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.31425293717993386,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -73.2814,
                                y: 126.2959263,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.8539862,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "head",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 27.202606,
                                y: 215.80192899999997,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.7884571406625651,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "tail-feathers",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 136.8823608,
                                y: 14.27751,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.330155984396695,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 0.8142036,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            mesh_deform_tracks: [
                (
                    attachment: "beak",
                    geometry: (
                        vertices: [
                            (
                                x: -41.00000000000001,
                                y: 59.889973000000055,
                            ),
                            (
                                x: -22.64,
                                y: 44.049961,
                            ),
                            (
                                x: -11.079999999999998,
                                y: 17.34995019999991,
                            ),
                            (
                                x: -0.81,
                                y: 17.349940000000004,
                            ),
                            (
                                x: 11.170000000000002,
                                y: 17.349950200000023,
                            ),
                            (
                                x: 17.59,
                                y: 44.90995319999996,
                            ),
                            (
                                x: 36.0,
                                y: 62.45997300000005,
                            ),
                            (
                                x: 36.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: 15.45,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -14.079999999999998,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -41.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: -6.369999999999999,
                                y: 76.57993999999997,
                            ),
                            (
                                x: -2.09,
                                y: 44.47994,
                            ),
                        ],
                        triangles: [
                            (5, 12, 4),
                            (2, 3, 12),
                            (4, 12, 3),
                            (2, 12, 1),
                            (12, 11, 1),
                            (1, 11, 0),
                            (12, 5, 11),
                            (5, 6, 11),
                            (0, 11, 10),
                            (6, 7, 11),
                            (11, 7, 8),
                            (10, 11, 9),
                            (11, 8, 9),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -28.3823583,
                                        y: -0.7013626299999999,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -29.283962,
                                        y: -0.7014892899999999,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -22.86287578,
                                        y: -0.5328942379999999,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -14.638443,
                                        y: -0.3328247,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: -27.835247699999993,
                                        y: -0.6489071099999999,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: -26.89439568,
                                        y: -0.6314678820000001,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: -13.46272725,
                                        y: -0.33247220499999997,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: -13.46272725,
                                        y: -0.33247220499999997,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: -13.5871615,
                                        y: 4.02124915,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: -21.135936250000004,
                                        y: -0.522170975,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: -25.3983522,
                                        y: -0.6276764100000001,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: -11.857162,
                                        y: -0.2698975,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -14.638443,
                                        y: -0.3328247,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "beak-down",
                    geometry: (
                        vertices: [
                            (
                                x: 32.99999999999999,
                                y: 17.349965800000007,
                            ),
                            (
                                x: -40.0,
                                y: 17.34996579999995,
                            ),
                            (
                                x: -40.0,
                                y: 96.3499658,
                            ),
                            (
                                x: 32.99999999999999,
                                y: 96.34996579999996,
                            ),
                        ],
                        triangles: [
                            (1, 3, 2),
                            (1, 0, 3),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -7.8193052,
                                        y: -0.18971435979999995,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -8.65350452,
                                        y: -1.398249868,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "body",
                    geometry: (
                        vertices: [
                            (
                                x: -76.99999127761296,
                                y: -83.77999755569459,
                            ),
                            (
                                x: 106.53007745189632,
                                y: -75.68011400350807,
                            ),
                            (
                                x: 186.97,
                                y: -9.149999999999991,
                            ),
                            (
                                x: 250.850657983381,
                                y: 73.62129105541433,
                            ),
                            (
                                x: 246.12587316635833,
                                y: 180.76913202409105,
                            ),
                            (
                                x: 206.23113615856937,
                                y: 253.25099266459225,
                            ),
                            (
                                x: 93.8101916594952,
                                y: 316.13716950764814,
                            ),
                            (
                                x: -123.9080310627031,
                                y: 306.53194204093774,
                            ),
                            (
                                x: -204.2301912584649,
                                y: 237.42460030732468,
                            ),
                            (
                                x: -249.9441914498958,
                                y: 171.44716879455586,
                            ),
                            (
                                x: -244.31162352044703,
                                y: 43.77989498082432,
                            ),
                            (
                                x: -177.6,
                                y: -29.799999999999997,
                            ),
                            (
                                x: -2.37257369585541,
                                y: 166.3821520424327,
                            ),
                            (
                                x: 0.21064384480120069,
                                y: 4.312213924678247,
                            ),
                            (
                                x: -132.46999999999997,
                                y: 8.740000000000009,
                            ),
                            (
                                x: -135.54146779717146,
                                y: 155.93384452809065,
                            ),
                            (
                                x: -7.836374060891108,
                                y: 264.35679603225503,
                            ),
                            (
                                x: 131.03999999999996,
                                y: 15.800000000000004,
                            ),
                            (
                                x: 119.6490066195412,
                                y: 170.6236299205022,
                            ),
                            (
                                x: 104.32717064889948,
                                y: 259.03521373609476,
                            ),
                            (
                                x: -131.68355290484746,
                                y: 249.76407207841112,
                            ),
                        ],
                        triangles: [
                            (18, 5, 19),
                            (15, 20, 8),
                            (18, 4, 5),
                            (9, 15, 8),
                            (15, 12, 20),
                            (12, 19, 16),
                            (20, 12, 16),
                            (12, 18, 19),
                            (10, 15, 9),
                            (12, 15, 14),
                            (17, 18, 12),
                            (16, 6, 7),
                            (20, 16, 7),
                            (16, 19, 6),
                            (5, 6, 19),
                            (20, 7, 8),
                            (18, 3, 4),
                            (13, 12, 14),
                            (17, 3, 18),
                            (2, 3, 17),
                            (11, 14, 10),
                            (0, 13, 14),
                            (11, 0, 14),
                            (1, 17, 13),
                            (1, 2, 17),
                            (0, 1, 13),
                            (17, 12, 13),
                            (14, 15, 10),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 6,
                                    offset: (
                                        x: -78.85269388495206,
                                        y: -0.41072412125071134,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -120.17188398563198,
                                        y: -16.51169695849773,
                                    ),
                                ),
                                (
                                    vertex: 13,
                                    offset: (
                                        x: -54.96386343155056,
                                        y: -1.4198703211469017,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: -32.04064,
                                        y: 2.440212,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: -49.95214267983155,
                                        y: -2.4962936992949527,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: -61.98454342063932,
                                        y: -6.841572564442725,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: -51.14857000000001,
                                        y: 3.9940414,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: -65.4725514476931,
                                        y: -11.14319624903243,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: -95.0148808050742,
                                        y: -7.954008462841174,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: -49.95589706957157,
                                        y: -3.537357906156922,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "head-base",
                    geometry: (
                        vertices: [
                            (
                                x: -302.2827186767867,
                                y: 36.12437282678735,
                            ),
                            (
                                x: -237.629796705222,
                                y: -41.172111996299975,
                            ),
                            (
                                x: -143.17236123932994,
                                y: -113.51381606349996,
                            ),
                            (
                                x: -62.274534257784,
                                y: -127.60528646479996,
                            ),
                            (
                                x: 61.01346419999999,
                                y: -127.85219167019996,
                            ),
                            (
                                x: 158.14949403927,
                                y: -114.59502533029996,
                            ),
                            (
                                x: 247.189465687462,
                                y: -57.67086391749996,
                            ),
                            (
                                x: 294.728844026572,
                                y: 40.01668846359996,
                            ),
                            (
                                x: 294.712048622298,
                                y: 87.52606972610005,
                            ),
                            (
                                x: 294.7225148816119,
                                y: 153.44947834220005,
                            ),
                            (
                                x: 280.7509907800747,
                                y: 175.27191373601266,
                            ),
                            (
                                x: 227.89390110283605,
                                y: 252.35869681760005,
                            ),
                            (
                                x: 165.149732527626,
                                y: 321.49510234469994,
                            ),
                            (
                                x: 135.48235056531595,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 102.392350565316,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 84.13963396531601,
                                y: 291.2105230502,
                            ),
                            (
                                x: 40.779876645529995,
                                y: 259.5672932535001,
                            ),
                            (
                                x: 0.8499217564819999,
                                y: 257.46636135790015,
                            ),
                            (
                                x: -45.93931964606201,
                                y: 262.3599592411001,
                            ),
                            (
                                x: -95.000355686652,
                                y: 290.3752656806,
                            ),
                            (
                                x: -113.250366034684,
                                y: 333.4005230501999,
                            ),
                            (
                                x: -142.92036603468398,
                                y: 333.40052305020004,
                            ),
                            (
                                x: -154.33036603468403,
                                y: 300.3405230502001,
                            ),
                            (
                                x: -227.35021282183,
                                y: 261.49253926150004,
                            ),
                            (
                                x: -295.81031212521,
                                y: 160.4404375505,
                            ),
                            (
                                x: -161.59376410000002,
                                y: 182.5739062498,
                            ),
                            (
                                x: 169.0779099,
                                y: 183.98481467780005,
                            ),
                            (
                                x: 173.52033339999997,
                                y: -2.3433158953999964,
                            ),
                            (
                                x: -162.0023555,
                                y: -4.190369021000038,
                            ),
                            (
                                x: -2.6964297999999993,
                                y: -17.360456775600028,
                            ),
                            (
                                x: -0.7368076999999998,
                                y: 197.56029815059992,
                            ),
                            (
                                x: -3.414852,
                                y: -78.31066278799997,
                            ),
                            (
                                x: -69.49587280000001,
                                y: -68.64875432159994,
                            ),
                            (
                                x: 55.67352259999999,
                                y: -73.16798404059998,
                            ),
                            (
                                x: -48.282765199999986,
                                y: -14.284210914400036,
                            ),
                            (
                                x: 39.581157399999995,
                                y: -10.934023039400016,
                            ),
                            (
                                x: -2.4860618,
                                y: -43.825984079600005,
                            ),
                            (
                                x: -27.2490326,
                                y: 157.07163885060004,
                            ),
                            (
                                x: 31.954375399999996,
                                y: 160.19530441880005,
                            ),
                            (
                                x: -2.3638891999999996,
                                y: 92.30519475760002,
                            ),
                            (
                                x: 86.08797320000001,
                                y: 213.98144795079995,
                            ),
                            (
                                x: -70.20600239999999,
                                y: 206.98573898720008,
                            ),
                            (
                                x: -103.1286768,
                                y: 220.73538239039988,
                            ),
                            (
                                x: 120.59334411786,
                                y: 242.9800452134001,
                            ),
                            (
                                x: 133.19967683958396,
                                y: 289.0531416048,
                            ),
                            (
                                x: -128.09010841180398,
                                y: 263.4273447862,
                            ),
                            (
                                x: -59.700905000000006,
                                y: 231.70517505500004,
                            ),
                            (
                                x: 1.8785182,
                                y: 230.8256580558001,
                            ),
                            (
                                x: 60.050631,
                                y: 228.66048503900004,
                            ),
                            (
                                x: 101.25132774147,
                                y: 268.52109939650006,
                            ),
                            (
                                x: -95.000082986366,
                                y: 260.7561069522999,
                            ),
                            (
                                x: 228.6116244,
                                y: 93.72415468360003,
                            ),
                            (
                                x: 214.81584519999996,
                                y: 31.59883067440001,
                            ),
                            (
                                x: 209.10739839999997,
                                y: 151.44323408960005,
                            ),
                            (
                                x: -226.67617861889877,
                                y: 86.21434794498725,
                            ),
                            (
                                x: -214.09243639604804,
                                y: 148.73462784380007,
                            ),
                            (
                                x: -201.619298,
                                y: 18.869441438000024,
                            ),
                            (
                                x: -94.3442594,
                                y: 185.29870600140003,
                            ),
                            (
                                x: 89.09039099999998,
                                y: 182.459935002,
                            ),
                            (
                                x: 57.2684322,
                                y: 190.8043531218,
                            ),
                            (
                                x: -50.9886442,
                                y: 189.88685425019992,
                            ),
                            (
                                x: -124.3329106,
                                y: 80.14848426859999,
                            ),
                            (
                                x: 125.1737202,
                                y: 88.25532999379993,
                            ),
                            (
                                x: -35.923480399999995,
                                y: 26.877163271200004,
                            ),
                            (
                                x: 39.4286116,
                                y: 24.275245600399955,
                            ),
                            (
                                x: 191.184819159578,
                                y: 213.1659689239,
                            ),
                            (
                                x: 241.40388425864117,
                                y: 156.06705908078726,
                            ),
                            (
                                x: 258.58431804838,
                                y: 92.80522072720004,
                            ),
                            (
                                x: 245.94778959999996,
                                y: 8.972285882399945,
                            ),
                            (
                                x: -188.6024734,
                                y: 217.8326582354,
                            ),
                            (
                                x: -246.923530937622,
                                y: 155.09885217890002,
                            ),
                            (
                                x: -258.406487490452,
                                y: 74.48899897339999,
                            ),
                            (
                                x: -215.05579740000005,
                                y: -4.437907120599959,
                            ),
                            (
                                x: -179.77161419999996,
                                y: -48.387005679799984,
                            ),
                            (
                                x: -135.55184119999998,
                                y: -63.698086842799995,
                            ),
                            (
                                x: 173.86403237971396,
                                y: -58.27454941529999,
                            ),
                            (
                                x: 109.7293618,
                                y: -64.65322433579999,
                            ),
                            (
                                x: 209.2655644,
                                y: -24.1521134564,
                            ),
                        ],
                        triangles: [
                            (3, 4, 31),
                            (31, 4, 33),
                            (4, 5, 76),
                            (4, 76, 33),
                            (3, 32, 2),
                            (2, 32, 74),
                            (3, 31, 32),
                            (5, 6, 75),
                            (5, 75, 76),
                            (1, 2, 73),
                            (2, 74, 73),
                            (33, 76, 35),
                            (32, 34, 74),
                            (75, 27, 76),
                            (73, 74, 28),
                            (75, 6, 77),
                            (76, 27, 35),
                            (75, 77, 27),
                            (77, 6, 68),
                            (6, 7, 68),
                            (1, 73, 72),
                            (73, 28, 72),
                            (1, 72, 0),
                            (77, 68, 52),
                            (77, 52, 27),
                            (72, 28, 56),
                            (28, 61, 56),
                            (27, 52, 62),
                            (72, 56, 0),
                            (68, 7, 52),
                            (67, 52, 7),
                            (0, 56, 71),
                            (71, 56, 54),
                            (56, 61, 54),
                            (61, 39, 37),
                            (37, 57, 61),
                            (37, 60, 57),
                            (52, 67, 51),
                            (52, 51, 62),
                            (67, 7, 8),
                            (0, 71, 24),
                            (54, 61, 55),
                            (55, 61, 25),
                            (61, 57, 25),
                            (71, 54, 70),
                            (71, 70, 24),
                            (62, 51, 53),
                            (62, 53, 26),
                            (62, 26, 58),
                            (54, 55, 70),
                            (38, 58, 59),
                            (39, 38, 37),
                            (67, 66, 51),
                            (51, 66, 53),
                            (67, 8, 66),
                            (66, 8, 9),
                            (25, 69, 55),
                            (66, 65, 53),
                            (37, 38, 30),
                            (37, 30, 60),
                            (38, 59, 30),
                            (53, 65, 26),
                            (66, 9, 10),
                            (66, 10, 65),
                            (55, 69, 70),
                            (70, 69, 24),
                            (24, 69, 23),
                            (59, 58, 40),
                            (58, 26, 40),
                            (40, 26, 43),
                            (26, 65, 43),
                            (25, 57, 42),
                            (25, 42, 69),
                            (57, 60, 41),
                            (57, 41, 42),
                            (65, 10, 11),
                            (59, 48, 30),
                            (59, 40, 48),
                            (48, 47, 30),
                            (30, 46, 60),
                            (60, 46, 41),
                            (30, 47, 46),
                            (47, 17, 18),
                            (18, 46, 47),
                            (41, 46, 42),
                            (65, 11, 43),
                            (40, 43, 48),
                            (69, 42, 45),
                            (69, 45, 23),
                            (42, 46, 50),
                            (42, 50, 45),
                            (47, 48, 16),
                            (48, 43, 49),
                            (48, 49, 16),
                            (47, 16, 17),
                            (46, 18, 50),
                            (43, 11, 44),
                            (43, 44, 49),
                            (44, 11, 12),
                            (16, 49, 15),
                            (18, 19, 50),
                            (50, 19, 45),
                            (23, 45, 22),
                            (19, 20, 45),
                            (21, 22, 45),
                            (20, 21, 45),
                            (49, 44, 15),
                            (15, 44, 14),
                            (44, 12, 13),
                            (44, 13, 14),
                            (31, 33, 36),
                            (31, 36, 32),
                            (36, 33, 35),
                            (32, 36, 34),
                            (74, 34, 28),
                            (34, 36, 29),
                            (36, 35, 29),
                            (64, 29, 35),
                            (29, 63, 34),
                            (34, 63, 28),
                            (29, 64, 63),
                            (35, 27, 64),
                            (28, 63, 61),
                            (64, 27, 62),
                            (63, 64, 39),
                            (64, 62, 39),
                            (63, 39, 61),
                            (39, 62, 38),
                            (38, 62, 58),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 28.521557382780003,
                                        y: 0.7581814753309998,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 28.47808520458,
                                        y: 0.7583704876189998,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 29.1561844277,
                                        y: 0.7580606772399998,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 29.469920272960003,
                                        y: 0.7579472757019999,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: 29.307801450200003,
                                        y: 0.7580249552889998,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: 28.8754298505,
                                        y: 0.7581826355159998,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: 28.75946559162,
                                        y: 0.7581953432119999,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: 28.48167960912,
                                        y: 0.7583282431449998,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: 28.52846791738,
                                        y: 0.7582744730709998,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: 28.49863728092,
                                        y: 0.7581751245579997,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: 28.5391516053,
                                        y: 0.7581968101609998,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: 28.473302931760003,
                                        y: 0.758246968429,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: 28.450881340060004,
                                        y: 0.7582713765719998,
                                    ),
                                ),
                                (
                                    vertex: 13,
                                    offset: (
                                        x: 28.45087446396,
                                        y: 0.7582155777519999,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: 28.45087446396,
                                        y: 0.7582155777519999,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: 28.45087446396,
                                        y: 0.7582155777519999,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: 28.4508913943,
                                        y: 0.75835296566,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: 28.45089454142,
                                        y: 0.7583785042039999,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: 28.45089260878,
                                        y: 0.758362821036,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: 28.45087518588,
                                        y: 0.7582214360559999,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: 28.45087446396,
                                        y: 0.7582155777519999,
                                    ),
                                ),
                                (
                                    vertex: 21,
                                    offset: (
                                        x: 28.45087446396,
                                        y: 0.7582155777519999,
                                    ),
                                ),
                                (
                                    vertex: 22,
                                    offset: (
                                        x: 28.45087446396,
                                        y: 0.7582155777519999,
                                    ),
                                ),
                                (
                                    vertex: 23,
                                    offset: (
                                        x: 40.212381046,
                                        y: 1.0713677317249997,
                                    ),
                                ),
                                (
                                    vertex: 24,
                                    offset: (
                                        x: 28.4508782249,
                                        y: 0.7582460973799998,
                                    ),
                                ),
                                (
                                    vertex: 25,
                                    offset: (
                                        x: -4.7085949309299995,
                                        y: -0.1203513914954,
                                    ),
                                ),
                                (
                                    vertex: 26,
                                    offset: (
                                        x: -18.26347638046,
                                        y: -0.457095173545,
                                    ),
                                ),
                                (
                                    vertex: 27,
                                    offset: (
                                        x: -18.47284594522,
                                        y: -0.457214716315,
                                    ),
                                ),
                                (
                                    vertex: 31,
                                    offset: (
                                        x: 24.473821802,
                                        y: 0.60154439066,
                                    ),
                                ),
                                (
                                    vertex: 32,
                                    offset: (
                                        x: 24.2633028664,
                                        y: 0.601619153112,
                                    ),
                                ),
                                (
                                    vertex: 37,
                                    offset: (
                                        x: -17.4195862795,
                                        y: -0.4329585741210001,
                                    ),
                                ),
                                (
                                    vertex: 38,
                                    offset: (
                                        x: -11.75324895444,
                                        y: -0.288821731738,
                                    ),
                                ),
                                (
                                    vertex: 39,
                                    offset: (
                                        x: -8.885871483519997,
                                        y: -0.216599871732,
                                    ),
                                ),
                                (
                                    vertex: 40,
                                    offset: (
                                        x: -10.27650465238,
                                        y: -0.26451355656799996,
                                    ),
                                ),
                                (
                                    vertex: 42,
                                    offset: (
                                        x: 8.254187824159999,
                                        y: 0.216739450288,
                                    ),
                                ),
                                (
                                    vertex: 43,
                                    offset: (
                                        x: 9.098050681700002,
                                        y: 0.24136245001359996,
                                    ),
                                ),
                                (
                                    vertex: 45,
                                    offset: (
                                        x: 22.6184331609,
                                        y: 0.602183659714,
                                    ),
                                ),
                                (
                                    vertex: 46,
                                    offset: (
                                        x: 22.7760198425,
                                        y: 0.6021473380250001,
                                    ),
                                ),
                                (
                                    vertex: 48,
                                    offset: (
                                        x: 9.16267484,
                                        y: 0.24128388310849996,
                                    ),
                                ),
                                (
                                    vertex: 50,
                                    offset: (
                                        x: 22.618434764849997,
                                        y: 0.6021882658809999,
                                    ),
                                ),
                                (
                                    vertex: 51,
                                    offset: (
                                        x: -17.930019630519997,
                                        y: -0.45690478129,
                                    ),
                                ),
                                (
                                    vertex: 52,
                                    offset: (
                                        x: -18.09705668008,
                                        y: -0.45700015366,
                                    ),
                                ),
                                (
                                    vertex: 53,
                                    offset: (
                                        x: -18.10611113472,
                                        y: -0.45700532344,
                                    ),
                                ),
                                (
                                    vertex: 54,
                                    offset: (
                                        x: -4.731688322539999,
                                        y: -0.12028558321119998,
                                    ),
                                ),
                                (
                                    vertex: 56,
                                    offset: (
                                        x: -1.90000032115,
                                        y: -0.048150792871000006,
                                    ),
                                ),
                                (
                                    vertex: 57,
                                    offset: (
                                        x: -13.268771727010003,
                                        y: -0.336875387228,
                                    ),
                                ),
                                (
                                    vertex: 58,
                                    offset: (
                                        x: -8.745673390399999,
                                        y: -0.21651100744200005,
                                    ),
                                ),
                                (
                                    vertex: 59,
                                    offset: (
                                        x: -10.569462464230002,
                                        y: -0.264639639228,
                                    ),
                                ),
                                (
                                    vertex: 60,
                                    offset: (
                                        x: -10.429679979970002,
                                        y: -0.264579479892,
                                    ),
                                ),
                                (
                                    vertex: 64,
                                    offset: (
                                        x: 13.32331042096,
                                        y: 0.312598992532,
                                    ),
                                ),
                                (
                                    vertex: 65,
                                    offset: (
                                        x: 9.23005148521,
                                        y: 0.2412014310144,
                                    ),
                                ),
                                (
                                    vertex: 66,
                                    offset: (
                                        x: 9.21972123807,
                                        y: 0.2411987342798,
                                    ),
                                ),
                                (
                                    vertex: 67,
                                    offset: (
                                        x: 9.159396351100002,
                                        y: 0.2412872992513,
                                    ),
                                ),
                                (
                                    vertex: 68,
                                    offset: (
                                        x: 9.236298944,
                                        y: 0.24119380070359997,
                                    ),
                                ),
                                (
                                    vertex: 69,
                                    offset: (
                                        x: 22.712833225899995,
                                        y: 0.602169777747,
                                    ),
                                ),
                                (
                                    vertex: 70,
                                    offset: (
                                        x: 23.00385626075,
                                        y: 0.602047376066,
                                    ),
                                ),
                                (
                                    vertex: 71,
                                    offset: (
                                        x: 23.166078790499995,
                                        y: 0.601996369036,
                                    ),
                                ),
                                (
                                    vertex: 72,
                                    offset: (
                                        x: 23.186926199899997,
                                        y: 0.6020014111670001,
                                    ),
                                ),
                                (
                                    vertex: 73,
                                    offset: (
                                        x: 23.377646146699995,
                                        y: 0.601933680011,
                                    ),
                                ),
                                (
                                    vertex: 74,
                                    offset: (
                                        x: 24.00042488619999,
                                        y: 0.601712510046,
                                    ),
                                ),
                                (
                                    vertex: 75,
                                    offset: (
                                        x: 9.41738216173,
                                        y: 0.2409711429182,
                                    ),
                                ),
                                (
                                    vertex: 76,
                                    offset: (
                                        x: 22.139140152049993,
                                        y: 0.5537419473740001,
                                    ),
                                ),
                                (
                                    vertex: 77,
                                    offset: (
                                        x: 9.389361616,
                                        y: 0.24100652163539996,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_eye-closed",
                    geometry: (
                        vertices: [
                            (
                                x: 212.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 32.99999999999999,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 33.0,
                                y: 47.69002999999998,
                            ),
                            (
                                x: 211.99999999999997,
                                y: 47.69002999999998,
                            ),
                        ],
                        triangles: [
                            (1, 3, 2),
                            (1, 0, 3),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -12.0819245,
                                        y: -0.296875,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -12.0819085,
                                        y: -0.2969055,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -12.0819085,
                                        y: -0.296997075,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -12.0819085,
                                        y: -0.29696655,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_eye-iris",
                    geometry: (
                        vertices: [
                            (
                                x: 212.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 32.99999999999999,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 33.0,
                                y: 47.69002999999998,
                            ),
                            (
                                x: 211.99999999999997,
                                y: 47.69002999999998,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -12.081936,
                                        y: -0.29695130000000003,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -12.081936,
                                        y: -0.29695130000000003,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -12.081936,
                                        y: -0.29695130000000003,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -12.081936,
                                        y: -0.29695130000000003,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_wing",
                    geometry: (
                        vertices: [
                            (
                                x: -185.82165405592303,
                                y: -259.6722994120935,
                            ),
                            (
                                x: -185.82164785616675,
                                y: -97.6741287723204,
                            ),
                            (
                                x: 34.18014581360052,
                                y: -97.67022031684418,
                            ),
                            (
                                x: 34.18014502771587,
                                y: -259.6699884261113,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 24.4951946448838,
                                        y: 143.65833841663104,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 15.002230214094917,
                                        y: 126.4908849618548,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 27.181005234768136,
                                        y: -8.66157653847424,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_eye-closed",
                    geometry: (
                        vertices: [
                            (
                                x: -34.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: -213.0,
                                y: -123.30997000000002,
                            ),
                            (
                                x: -213.00000000000003,
                                y: 47.69002999999992,
                            ),
                            (
                                x: -34.0,
                                y: 47.69002999999992,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -20.71193,
                                        y: -0.50876615,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 5.178069499999999,
                                        y: 0.12663269000000002,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 5.1780695,
                                        y: 0.12666321,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -20.712005,
                                        y: -0.5088043,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_eye-iris",
                    geometry: (
                        vertices: [
                            (
                                x: -34.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: -213.0,
                                y: -123.30997000000002,
                            ),
                            (
                                x: -213.00000000000003,
                                y: 47.69002999999992,
                            ),
                            (
                                x: -34.0,
                                y: 47.69002999999992,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -20.7119905,
                                        y: -0.5087585499999999,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 5.178108,
                                        y: 0.12660218,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 5.178108,
                                        y: 0.12660218,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -20.7119905,
                                        y: -0.5087585499999999,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_wing",
                    geometry: (
                        vertices: [
                            (
                                x: -185.8204856967925,
                                y: 106.3316531326988,
                            ),
                            (
                                x: -185.8204795843567,
                                y: 268.3298495381089,
                            ),
                            (
                                x: 34.18033782477954,
                                y: 268.32917943753546,
                            ),
                            (
                                x: 34.18033677693347,
                                y: 106.32948862517948,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 13.746005345422018,
                                        y: 84.84473756900864,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.7998280318844266,
                                        y: 69.0656303365135,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            events: [],
        ),
        (
            id: "up",
            name: "Up",
            duration_s: 1.0,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "branch-1",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.5569563983803331,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "branch-2",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -0.5728217205336418,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "control",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 213.73477000000003,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0,
                                y: 0.8351325,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "head",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 146.85708,
                                y: 0.328029,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [],
                ),
                (
                    node: "owl-base",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 138.9385843,
                                y: 75.26672,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [],
                ),
                (
                    node: "tail-feathers",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.4747452,
                                y: -41.8894,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.125217,
                                y: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            mesh_deform_tracks: [
                (
                    attachment: "beak",
                    geometry: (
                        vertices: [
                            (
                                x: -41.00000000000001,
                                y: 59.889973000000055,
                            ),
                            (
                                x: -22.64,
                                y: 44.049961,
                            ),
                            (
                                x: -11.079999999999998,
                                y: 17.34995019999991,
                            ),
                            (
                                x: -0.81,
                                y: 17.349940000000004,
                            ),
                            (
                                x: 11.170000000000002,
                                y: 17.349950200000023,
                            ),
                            (
                                x: 17.59,
                                y: 44.90995319999996,
                            ),
                            (
                                x: 36.0,
                                y: 62.45997300000005,
                            ),
                            (
                                x: 36.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: 15.45,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -14.079999999999998,
                                y: 99.34997299999998,
                            ),
                            (
                                x: -41.0,
                                y: 82.14997300000005,
                            ),
                            (
                                x: -6.369999999999999,
                                y: 76.57993999999997,
                            ),
                            (
                                x: -2.09,
                                y: 44.47994,
                            ),
                        ],
                        triangles: [
                            (5, 12, 4),
                            (2, 3, 12),
                            (4, 12, 3),
                            (2, 12, 1),
                            (12, 11, 1),
                            (1, 11, 0),
                            (12, 5, 11),
                            (5, 6, 11),
                            (0, 11, 10),
                            (6, 7, 11),
                            (11, 7, 8),
                            (10, 11, 9),
                            (11, 8, 9),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -5.335785,
                                        y: 12.0409395,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -3.735048074999999,
                                        y: 26.0821585,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.6007403,
                                        y: 14.05597,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: -4.268647659999999,
                                        y: 22.3560023,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: 1.067199154,
                                        y: 4.310252568,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: -1.947848535,
                                        y: 50.5812955,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: 2.7269863,
                                        y: 49.419399000000006,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: 3.735014,
                                        y: 4.472473,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -1.0672015,
                                        y: 16.611694,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "body",
                    geometry: (
                        vertices: [
                            (
                                x: -76.99999127761296,
                                y: -83.77999755569459,
                            ),
                            (
                                x: 106.53007745189632,
                                y: -75.68011400350807,
                            ),
                            (
                                x: 186.97,
                                y: -9.149999999999991,
                            ),
                            (
                                x: 250.850657983381,
                                y: 73.62129105541433,
                            ),
                            (
                                x: 246.12587316635833,
                                y: 180.76913202409105,
                            ),
                            (
                                x: 206.23113615856937,
                                y: 253.25099266459225,
                            ),
                            (
                                x: 93.8101916594952,
                                y: 316.13716950764814,
                            ),
                            (
                                x: -123.9080310627031,
                                y: 306.53194204093774,
                            ),
                            (
                                x: -204.2301912584649,
                                y: 237.42460030732468,
                            ),
                            (
                                x: -249.9441914498958,
                                y: 171.44716879455586,
                            ),
                            (
                                x: -244.31162352044703,
                                y: 43.77989498082432,
                            ),
                            (
                                x: -177.6,
                                y: -29.799999999999997,
                            ),
                            (
                                x: -2.37257369585541,
                                y: 166.3821520424327,
                            ),
                            (
                                x: 0.21064384480120069,
                                y: 4.312213924678247,
                            ),
                            (
                                x: -132.46999999999997,
                                y: 8.740000000000009,
                            ),
                            (
                                x: -135.54146779717146,
                                y: 155.93384452809065,
                            ),
                            (
                                x: -7.836374060891108,
                                y: 264.35679603225503,
                            ),
                            (
                                x: 131.03999999999996,
                                y: 15.800000000000004,
                            ),
                            (
                                x: 119.6490066195412,
                                y: 170.6236299205022,
                            ),
                            (
                                x: 104.32717064889948,
                                y: 259.03521373609476,
                            ),
                            (
                                x: -131.68355290484746,
                                y: 249.76407207841112,
                            ),
                        ],
                        triangles: [
                            (18, 5, 19),
                            (15, 20, 8),
                            (18, 4, 5),
                            (9, 15, 8),
                            (15, 12, 20),
                            (12, 19, 16),
                            (20, 12, 16),
                            (12, 18, 19),
                            (10, 15, 9),
                            (12, 15, 14),
                            (17, 18, 12),
                            (16, 6, 7),
                            (20, 16, 7),
                            (16, 19, 6),
                            (5, 6, 19),
                            (20, 7, 8),
                            (18, 3, 4),
                            (13, 12, 14),
                            (17, 3, 18),
                            (2, 3, 17),
                            (11, 14, 10),
                            (0, 13, 14),
                            (11, 0, 14),
                            (1, 17, 13),
                            (1, 2, 17),
                            (0, 1, 13),
                            (17, 12, 13),
                            (14, 15, 10),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -33.5435753255893,
                                        y: 18.824729742600653,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: -1.3410852062102867,
                                        y: 30.39780149265076,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: -1.3410852062102867,
                                        y: 30.39780149265076,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: 18.59296650183156,
                                        y: 13.22858121710374,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -4.277769040793155,
                                        y: 96.96267787580342,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: 6.147728,
                                        y: 56.708110000000005,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: -6.060830413184455,
                                        y: 95.33860047579516,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: -3.984654010894267,
                                        y: 90.31872585300272,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: -15.373829999999998,
                                        y: 56.54142999999999,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: -4.230789137306388,
                                        y: 95.89771759948536,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: -3.958226409601573,
                                        y: 89.71966850057981,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: -3.9171962581583273,
                                        y: 88.789673158294,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "head-base",
                    geometry: (
                        vertices: [
                            (
                                x: -302.2827186767867,
                                y: 36.12437282678735,
                            ),
                            (
                                x: -237.629796705222,
                                y: -41.172111996299975,
                            ),
                            (
                                x: -143.17236123932994,
                                y: -113.51381606349996,
                            ),
                            (
                                x: -62.274534257784,
                                y: -127.60528646479996,
                            ),
                            (
                                x: 61.01346419999999,
                                y: -127.85219167019996,
                            ),
                            (
                                x: 158.14949403927,
                                y: -114.59502533029996,
                            ),
                            (
                                x: 247.189465687462,
                                y: -57.67086391749996,
                            ),
                            (
                                x: 294.728844026572,
                                y: 40.01668846359996,
                            ),
                            (
                                x: 294.712048622298,
                                y: 87.52606972610005,
                            ),
                            (
                                x: 294.7225148816119,
                                y: 153.44947834220005,
                            ),
                            (
                                x: 280.7509907800747,
                                y: 175.27191373601266,
                            ),
                            (
                                x: 227.89390110283605,
                                y: 252.35869681760005,
                            ),
                            (
                                x: 165.149732527626,
                                y: 321.49510234469994,
                            ),
                            (
                                x: 135.48235056531595,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 102.392350565316,
                                y: 333.4005230501999,
                            ),
                            (
                                x: 84.13963396531601,
                                y: 291.2105230502,
                            ),
                            (
                                x: 40.779876645529995,
                                y: 259.5672932535001,
                            ),
                            (
                                x: 0.8499217564819999,
                                y: 257.46636135790015,
                            ),
                            (
                                x: -45.93931964606201,
                                y: 262.3599592411001,
                            ),
                            (
                                x: -95.000355686652,
                                y: 290.3752656806,
                            ),
                            (
                                x: -113.250366034684,
                                y: 333.4005230501999,
                            ),
                            (
                                x: -142.92036603468398,
                                y: 333.40052305020004,
                            ),
                            (
                                x: -154.33036603468403,
                                y: 300.3405230502001,
                            ),
                            (
                                x: -227.35021282183,
                                y: 261.49253926150004,
                            ),
                            (
                                x: -295.81031212521,
                                y: 160.4404375505,
                            ),
                            (
                                x: -161.59376410000002,
                                y: 182.5739062498,
                            ),
                            (
                                x: 169.0779099,
                                y: 183.98481467780005,
                            ),
                            (
                                x: 173.52033339999997,
                                y: -2.3433158953999964,
                            ),
                            (
                                x: -162.0023555,
                                y: -4.190369021000038,
                            ),
                            (
                                x: -2.6964297999999993,
                                y: -17.360456775600028,
                            ),
                            (
                                x: -0.7368076999999998,
                                y: 197.56029815059992,
                            ),
                            (
                                x: -3.414852,
                                y: -78.31066278799997,
                            ),
                            (
                                x: -69.49587280000001,
                                y: -68.64875432159994,
                            ),
                            (
                                x: 55.67352259999999,
                                y: -73.16798404059998,
                            ),
                            (
                                x: -48.282765199999986,
                                y: -14.284210914400036,
                            ),
                            (
                                x: 39.581157399999995,
                                y: -10.934023039400016,
                            ),
                            (
                                x: -2.4860618,
                                y: -43.825984079600005,
                            ),
                            (
                                x: -27.2490326,
                                y: 157.07163885060004,
                            ),
                            (
                                x: 31.954375399999996,
                                y: 160.19530441880005,
                            ),
                            (
                                x: -2.3638891999999996,
                                y: 92.30519475760002,
                            ),
                            (
                                x: 86.08797320000001,
                                y: 213.98144795079995,
                            ),
                            (
                                x: -70.20600239999999,
                                y: 206.98573898720008,
                            ),
                            (
                                x: -103.1286768,
                                y: 220.73538239039988,
                            ),
                            (
                                x: 120.59334411786,
                                y: 242.9800452134001,
                            ),
                            (
                                x: 133.19967683958396,
                                y: 289.0531416048,
                            ),
                            (
                                x: -128.09010841180398,
                                y: 263.4273447862,
                            ),
                            (
                                x: -59.700905000000006,
                                y: 231.70517505500004,
                            ),
                            (
                                x: 1.8785182,
                                y: 230.8256580558001,
                            ),
                            (
                                x: 60.050631,
                                y: 228.66048503900004,
                            ),
                            (
                                x: 101.25132774147,
                                y: 268.52109939650006,
                            ),
                            (
                                x: -95.000082986366,
                                y: 260.7561069522999,
                            ),
                            (
                                x: 228.6116244,
                                y: 93.72415468360003,
                            ),
                            (
                                x: 214.81584519999996,
                                y: 31.59883067440001,
                            ),
                            (
                                x: 209.10739839999997,
                                y: 151.44323408960005,
                            ),
                            (
                                x: -226.67617861889877,
                                y: 86.21434794498725,
                            ),
                            (
                                x: -214.09243639604804,
                                y: 148.73462784380007,
                            ),
                            (
                                x: -201.619298,
                                y: 18.869441438000024,
                            ),
                            (
                                x: -94.3442594,
                                y: 185.29870600140003,
                            ),
                            (
                                x: 89.09039099999998,
                                y: 182.459935002,
                            ),
                            (
                                x: 57.2684322,
                                y: 190.8043531218,
                            ),
                            (
                                x: -50.9886442,
                                y: 189.88685425019992,
                            ),
                            (
                                x: -124.3329106,
                                y: 80.14848426859999,
                            ),
                            (
                                x: 125.1737202,
                                y: 88.25532999379993,
                            ),
                            (
                                x: -35.923480399999995,
                                y: 26.877163271200004,
                            ),
                            (
                                x: 39.4286116,
                                y: 24.275245600399955,
                            ),
                            (
                                x: 191.184819159578,
                                y: 213.1659689239,
                            ),
                            (
                                x: 241.40388425864117,
                                y: 156.06705908078726,
                            ),
                            (
                                x: 258.58431804838,
                                y: 92.80522072720004,
                            ),
                            (
                                x: 245.94778959999996,
                                y: 8.972285882399945,
                            ),
                            (
                                x: -188.6024734,
                                y: 217.8326582354,
                            ),
                            (
                                x: -246.923530937622,
                                y: 155.09885217890002,
                            ),
                            (
                                x: -258.406487490452,
                                y: 74.48899897339999,
                            ),
                            (
                                x: -215.05579740000005,
                                y: -4.437907120599959,
                            ),
                            (
                                x: -179.77161419999996,
                                y: -48.387005679799984,
                            ),
                            (
                                x: -135.55184119999998,
                                y: -63.698086842799995,
                            ),
                            (
                                x: 173.86403237971396,
                                y: -58.27454941529999,
                            ),
                            (
                                x: 109.7293618,
                                y: -64.65322433579999,
                            ),
                            (
                                x: 209.2655644,
                                y: -24.1521134564,
                            ),
                        ],
                        triangles: [
                            (3, 4, 31),
                            (31, 4, 33),
                            (4, 5, 76),
                            (4, 76, 33),
                            (3, 32, 2),
                            (2, 32, 74),
                            (3, 31, 32),
                            (5, 6, 75),
                            (5, 75, 76),
                            (1, 2, 73),
                            (2, 74, 73),
                            (33, 76, 35),
                            (32, 34, 74),
                            (75, 27, 76),
                            (73, 74, 28),
                            (75, 6, 77),
                            (76, 27, 35),
                            (75, 77, 27),
                            (77, 6, 68),
                            (6, 7, 68),
                            (1, 73, 72),
                            (73, 28, 72),
                            (1, 72, 0),
                            (77, 68, 52),
                            (77, 52, 27),
                            (72, 28, 56),
                            (28, 61, 56),
                            (27, 52, 62),
                            (72, 56, 0),
                            (68, 7, 52),
                            (67, 52, 7),
                            (0, 56, 71),
                            (71, 56, 54),
                            (56, 61, 54),
                            (61, 39, 37),
                            (37, 57, 61),
                            (37, 60, 57),
                            (52, 67, 51),
                            (52, 51, 62),
                            (67, 7, 8),
                            (0, 71, 24),
                            (54, 61, 55),
                            (55, 61, 25),
                            (61, 57, 25),
                            (71, 54, 70),
                            (71, 70, 24),
                            (62, 51, 53),
                            (62, 53, 26),
                            (62, 26, 58),
                            (54, 55, 70),
                            (38, 58, 59),
                            (39, 38, 37),
                            (67, 66, 51),
                            (51, 66, 53),
                            (67, 8, 66),
                            (66, 8, 9),
                            (25, 69, 55),
                            (66, 65, 53),
                            (37, 38, 30),
                            (37, 30, 60),
                            (38, 59, 30),
                            (53, 65, 26),
                            (66, 9, 10),
                            (66, 10, 65),
                            (55, 69, 70),
                            (70, 69, 24),
                            (24, 69, 23),
                            (59, 58, 40),
                            (58, 26, 40),
                            (40, 26, 43),
                            (26, 65, 43),
                            (25, 57, 42),
                            (25, 42, 69),
                            (57, 60, 41),
                            (57, 41, 42),
                            (65, 10, 11),
                            (59, 48, 30),
                            (59, 40, 48),
                            (48, 47, 30),
                            (30, 46, 60),
                            (60, 46, 41),
                            (30, 47, 46),
                            (47, 17, 18),
                            (18, 46, 47),
                            (41, 46, 42),
                            (65, 11, 43),
                            (40, 43, 48),
                            (69, 42, 45),
                            (69, 45, 23),
                            (42, 46, 50),
                            (42, 50, 45),
                            (47, 48, 16),
                            (48, 43, 49),
                            (48, 49, 16),
                            (47, 16, 17),
                            (46, 18, 50),
                            (43, 11, 44),
                            (43, 44, 49),
                            (44, 11, 12),
                            (16, 49, 15),
                            (18, 19, 50),
                            (50, 19, 45),
                            (23, 45, 22),
                            (19, 20, 45),
                            (21, 22, 45),
                            (20, 21, 45),
                            (49, 44, 15),
                            (15, 44, 14),
                            (44, 12, 13),
                            (44, 13, 14),
                            (31, 33, 36),
                            (31, 36, 32),
                            (36, 33, 35),
                            (32, 36, 34),
                            (74, 34, 28),
                            (34, 36, 29),
                            (36, 35, 29),
                            (64, 29, 35),
                            (29, 63, 34),
                            (34, 63, 28),
                            (29, 64, 63),
                            (35, 27, 64),
                            (28, 63, 61),
                            (64, 27, 62),
                            (63, 64, 39),
                            (64, 62, 39),
                            (63, 39, 61),
                            (39, 62, 38),
                            (38, 62, 58),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 13.6018669362,
                                        y: -20.3020998508,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 1.6563721561329998,
                                        y: -19.898645886699995,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 0.763024005815,
                                        y: -9.418564,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 5.32189763798,
                                        y: -24.384282088499997,
                                    ),
                                ),
                                (
                                    vertex: 4,
                                    offset: (
                                        x: -3.5172114714899996,
                                        y: -21.83729549999,
                                    ),
                                ),
                                (
                                    vertex: 5,
                                    offset: (
                                        x: -1.445667032828,
                                        y: -2.45101376848,
                                    ),
                                ),
                                (
                                    vertex: 6,
                                    offset: (
                                        x: -16.65263,
                                        y: -10.76700080448,
                                    ),
                                ),
                                (
                                    vertex: 7,
                                    offset: (
                                        x: -25.2080535538,
                                        y: -31.8734058224,
                                    ),
                                ),
                                (
                                    vertex: 8,
                                    offset: (
                                        x: -6.991746788969999,
                                        y: -11.689586565150002,
                                    ),
                                ),
                                (
                                    vertex: 9,
                                    offset: (
                                        x: -4.82524068474,
                                        y: -8.057676186179998,
                                    ),
                                ),
                                (
                                    vertex: 10,
                                    offset: (
                                        x: -3.5221909327299996,
                                        y: -6.610060174579999,
                                    ),
                                ),
                                (
                                    vertex: 11,
                                    offset: (
                                        x: -1.142525485697,
                                        y: -12.328373492900004,
                                    ),
                                ),
                                (
                                    vertex: 12,
                                    offset: (
                                        x: -1.0922182581099995,
                                        y: -52.56729617879999,
                                    ),
                                ),
                                (
                                    vertex: 13,
                                    offset: (
                                        x: -0.796903756516,
                                        y: -40.0709474008,
                                    ),
                                ),
                                (
                                    vertex: 14,
                                    offset: (
                                        x: -0.796903810848,
                                        y: -37.7955574008,
                                    ),
                                ),
                                (
                                    vertex: 15,
                                    offset: (
                                        x: -0.084782123785,
                                        y: -10.662506,
                                    ),
                                ),
                                (
                                    vertex: 16,
                                    offset: (
                                        x: -0.14596882535199998,
                                        y: -5.079650999999999,
                                    ),
                                ),
                                (
                                    vertex: 17,
                                    offset: (
                                        x: -0.6921487941930001,
                                        y: -3.877289,
                                    ),
                                ),
                                (
                                    vertex: 18,
                                    offset: (
                                        x: -1.312201276411,
                                        y: -3.280426,
                                    ),
                                ),
                                (
                                    vertex: 19,
                                    offset: (
                                        x: -1.899673220806,
                                        y: -4.749083999999999,
                                    ),
                                ),
                                (
                                    vertex: 20,
                                    offset: (
                                        x: -3.164913556516,
                                        y: -34.1459946842,
                                    ),
                                ),
                                (
                                    vertex: 21,
                                    offset: (
                                        x: -3.573270956516001,
                                        y: -35.166897400799996,
                                    ),
                                ),
                                (
                                    vertex: 22,
                                    offset: (
                                        x: -6.1357292834,
                                        y: -14.0434041498,
                                    ),
                                ),
                                (
                                    vertex: 23,
                                    offset: (
                                        x: 2.20313242155,
                                        y: -18.5754542155,
                                    ),
                                ),
                                (
                                    vertex: 24,
                                    offset: (
                                        x: 0.13325542316499997,
                                        y: -1.5991515999999997,
                                    ),
                                ),
                                (
                                    vertex: 25,
                                    offset: (
                                        x: -12.191815999999998,
                                        y: 22.3591737888,
                                    ),
                                ),
                                (
                                    vertex: 26,
                                    offset: (
                                        x: 5.0652536346299994,
                                        y: 3.2636483182149996,
                                    ),
                                ),
                                (
                                    vertex: 27,
                                    offset: (
                                        x: -22.885799999999996,
                                        y: 8.28091409898,
                                    ),
                                ),
                                (
                                    vertex: 28,
                                    offset: (
                                        x: 41.66197524649999,
                                        y: -1.7217221323499998,
                                    ),
                                ),
                                (
                                    vertex: 29,
                                    offset: (
                                        x: 4.1791073686999995,
                                        y: 25.9805874741,
                                    ),
                                ),
                                (
                                    vertex: 30,
                                    offset: (
                                        x: 2.966096438546,
                                        y: 27.6836592995,
                                    ),
                                ),
                                (
                                    vertex: 31,
                                    offset: (
                                        x: 2.7216429192,
                                        y: -33.998592534,
                                    ),
                                ),
                                (
                                    vertex: 32,
                                    offset: (
                                        x: 7.869417425360001,
                                        y: -18.826707394,
                                    ),
                                ),
                                (
                                    vertex: 33,
                                    offset: (
                                        x: -1.168111455564,
                                        y: -27.4085697848,
                                    ),
                                ),
                                (
                                    vertex: 34,
                                    offset: (
                                        x: 17.6918815238,
                                        y: 32.6524018498,
                                    ),
                                ),
                                (
                                    vertex: 35,
                                    offset: (
                                        x: -2.707212275596,
                                        y: 5.6304744498699995,
                                    ),
                                ),
                                (
                                    vertex: 36,
                                    offset: (
                                        x: -0.894586953476,
                                        y: -15.20693265716,
                                    ),
                                ),
                                (
                                    vertex: 37,
                                    offset: (
                                        x: 3.3286391995540003,
                                        y: 35.79276471149999,
                                    ),
                                ),
                                (
                                    vertex: 38,
                                    offset: (
                                        x: 12.073086067919998,
                                        y: 27.0539068041,
                                    ),
                                ),
                                (
                                    vertex: 39,
                                    offset: (
                                        x: 5.47909226172,
                                        y: 50.569114469599995,
                                    ),
                                ),
                                (
                                    vertex: 40,
                                    offset: (
                                        x: 2.23163380918,
                                        y: 13.2733890972,
                                    ),
                                ),
                                (
                                    vertex: 41,
                                    offset: (
                                        x: 1.274945633984,
                                        y: 21.459597680799995,
                                    ),
                                ),
                                (
                                    vertex: 42,
                                    offset: (
                                        x: 0.1241681444096,
                                        y: 13.93943576832,
                                    ),
                                ),
                                (
                                    vertex: 43,
                                    offset: (
                                        x: 1.01487279241,
                                        y: -3.3796135320000005,
                                    ),
                                ),
                                (
                                    vertex: 44,
                                    offset: (
                                        x: -0.7573917499679997,
                                        y: -11.342467999999997,
                                    ),
                                ),
                                (
                                    vertex: 45,
                                    offset: (
                                        x: -2.1635747931,
                                        y: -5.387573,
                                    ),
                                ),
                                (
                                    vertex: 46,
                                    offset: (
                                        x: -1.0253053047250005,
                                        y: 6.0355453985,
                                    ),
                                ),
                                (
                                    vertex: 47,
                                    offset: (
                                        x: 0.2190723268191,
                                        y: 8.366549030569997,
                                    ),
                                ),
                                (
                                    vertex: 48,
                                    offset: (
                                        x: 0.399891391455,
                                        y: 3.2891485092000003,
                                    ),
                                ),
                                (
                                    vertex: 49,
                                    offset: (
                                        x: 1.21575505623,
                                        y: -5.237854,
                                    ),
                                ),
                                (
                                    vertex: 50,
                                    offset: (
                                        x: -0.7475873120989999,
                                        y: -3.82845157673,
                                    ),
                                ),
                                (
                                    vertex: 51,
                                    offset: (
                                        x: -14.627739999999998,
                                        y: -5.073428890879999,
                                    ),
                                ),
                                (
                                    vertex: 52,
                                    offset: (
                                        x: -27.18016876496,
                                        y: 8.5231120676,
                                    ),
                                ),
                                (
                                    vertex: 53,
                                    offset: (
                                        x: 5.1670290644799985,
                                        y: 0.830590547392,
                                    ),
                                ),
                                (
                                    vertex: 54,
                                    offset: (
                                        x: 9.5289675058,
                                        y: 7.286962710909999,
                                    ),
                                ),
                                (
                                    vertex: 55,
                                    offset: (
                                        x: -6.25731951854,
                                        y: 7.43322246232,
                                    ),
                                ),
                                (
                                    vertex: 56,
                                    offset: (
                                        x: 20.624605,
                                        y: 8.711976635599997,
                                    ),
                                ),
                                (
                                    vertex: 57,
                                    offset: (
                                        x: 0.874181670253,
                                        y: 23.78748896353,
                                    ),
                                ),
                                (
                                    vertex: 58,
                                    offset: (
                                        x: 16.1556222668,
                                        y: 11.2018219788,
                                    ),
                                ),
                                (
                                    vertex: 59,
                                    offset: (
                                        x: 2.982137656278,
                                        y: 21.7774182435,
                                    ),
                                ),
                                (
                                    vertex: 60,
                                    offset: (
                                        x: 2.0727081575099997,
                                        y: 26.906514867019993,
                                    ),
                                ),
                                (
                                    vertex: 61,
                                    offset: (
                                        x: 8.030073729669999,
                                        y: 34.76835561635001,
                                    ),
                                ),
                                (
                                    vertex: 62,
                                    offset: (
                                        x: -2.0747875679649996,
                                        y: 25.504703324909997,
                                    ),
                                ),
                                (
                                    vertex: 63,
                                    offset: (
                                        x: 5.829941361639999,
                                        y: 51.1726524208,
                                    ),
                                ),
                                (
                                    vertex: 64,
                                    offset: (
                                        x: -2.440296572636,
                                        y: 33.930042841440006,
                                    ),
                                ),
                                (
                                    vertex: 65,
                                    offset: (
                                        x: -2.693652882049999,
                                        y: -2.24720090696,
                                    ),
                                ),
                                (
                                    vertex: 66,
                                    offset: (
                                        x: -11.82574788065,
                                        y: 1.760626582917,
                                    ),
                                ),
                                (
                                    vertex: 67,
                                    offset: (
                                        x: -23.278679783310004,
                                        y: 0.572662356991,
                                    ),
                                ),
                                (
                                    vertex: 68,
                                    offset: (
                                        x: -32.64075,
                                        y: -6.79361381708,
                                    ),
                                ),
                                (
                                    vertex: 69,
                                    offset: (
                                        x: 1.1957046829129998,
                                        y: 3.086058198155,
                                    ),
                                ),
                                (
                                    vertex: 70,
                                    offset: (
                                        x: 8.54794693508,
                                        y: 4.4605480357700005,
                                    ),
                                ),
                                (
                                    vertex: 71,
                                    offset: (
                                        x: 17.04590943352,
                                        y: -1.8007719170899996,
                                    ),
                                ),
                                (
                                    vertex: 72,
                                    offset: (
                                        x: 19.291250000000005,
                                        y: -9.12231672673,
                                    ),
                                ),
                                (
                                    vertex: 73,
                                    offset: (
                                        x: 15.57167480367,
                                        y: -18.28443493052,
                                    ),
                                ),
                                (
                                    vertex: 74,
                                    offset: (
                                        x: 13.05333257048,
                                        y: -13.972954907799998,
                                    ),
                                ),
                                (
                                    vertex: 75,
                                    offset: (
                                        x: -21.42507208752,
                                        y: -10.96931223478,
                                    ),
                                ),
                                (
                                    vertex: 76,
                                    offset: (
                                        x: -9.32415187821,
                                        y: -18.2418951771,
                                    ),
                                ),
                                (
                                    vertex: 77,
                                    offset: (
                                        x: -28.45085455812,
                                        y: -4.4924667371,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_eye-closed",
                    geometry: (
                        vertices: [
                            (
                                x: 212.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 32.99999999999999,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 33.0,
                                y: 47.69002999999998,
                            ),
                            (
                                x: 211.99999999999997,
                                y: 47.69002999999998,
                            ),
                        ],
                        triangles: [
                            (1, 3, 2),
                            (1, 0, 3),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -1.5258789999999996e-5,
                                        y: 16.907058499999998,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -9.536743e-6,
                                        y: 16.907058499999998,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -1.9073485e-6,
                                        y: 16.907058499999998,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -2.861022999999999e-5,
                                        y: 16.907058499999998,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_eye-iris",
                    geometry: (
                        vertices: [
                            (
                                x: 212.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 32.99999999999999,
                                y: -123.30996999999996,
                            ),
                            (
                                x: 33.0,
                                y: 47.69002999999998,
                            ),
                            (
                                x: 211.99999999999997,
                                y: 47.69002999999998,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -1.0618495e-6,
                                        y: 16.907106,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -1.09913515e-6,
                                        y: 16.907106,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -1.09913515e-6,
                                        y: 16.907106,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.09913515e-6,
                                        y: 16.907106,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "L_wing",
                    geometry: (
                        vertices: [
                            (
                                x: -185.82165405592303,
                                y: -259.6722994120935,
                            ),
                            (
                                x: -185.82164785616675,
                                y: -97.6741287723204,
                            ),
                            (
                                x: 34.18014581360052,
                                y: -97.67022031684418,
                            ),
                            (
                                x: 34.18014502771587,
                                y: -259.6699884261113,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -2.2538237454146226,
                                        y: 38.3159679993387,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 41.69665176306481,
                                        y: -10.142455241871232,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: 96.91683915292644,
                                        y: -6.555810879158357e-8,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -48.175481134656295,
                                        y: -22.234859145798797,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_eye-closed",
                    geometry: (
                        vertices: [
                            (
                                x: -34.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: -213.0,
                                y: -123.30997000000002,
                            ),
                            (
                                x: -213.00000000000003,
                                y: 47.69002999999992,
                            ),
                            (
                                x: -34.0,
                                y: 47.69002999999992,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 2.861023e-6,
                                        y: 16.9069975,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -1.9073485e-6,
                                        y: 16.907058499999998,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -3.2424925e-5,
                                        y: 16.9070585,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 1.9073485e-6,
                                        y: 16.907058499999998,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_eye-iris",
                    geometry: (
                        vertices: [
                            (
                                x: -34.0,
                                y: -123.30996999999996,
                            ),
                            (
                                x: -213.0,
                                y: -123.30997000000002,
                            ),
                            (
                                x: -213.00000000000003,
                                y: 47.69002999999992,
                            ),
                            (
                                x: -34.0,
                                y: 47.69002999999992,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: -3.7285650000000094e-8,
                                        y: 16.907106,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: -1.09913515e-6,
                                        y: 16.907106,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -1.09913515e-6,
                                        y: 16.907106,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: -1.09913515e-6,
                                        y: 16.907106,
                                    ),
                                ),
                            ],
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    attachment: "R_wing",
                    geometry: (
                        vertices: [
                            (
                                x: -185.8204856967925,
                                y: 106.3316531326988,
                            ),
                            (
                                x: -185.8204795843567,
                                y: 268.3298495381089,
                            ),
                            (
                                x: 34.18033782477954,
                                y: 268.32917943753546,
                            ),
                            (
                                x: 34.18033677693347,
                                y: 106.32948862517948,
                            ),
                        ],
                        triangles: [
                            (1, 0, 3),
                            (1, 3, 2),
                        ],
                    ),
                    keys: [
                        (
                            time_s: 0.0,
                            offsets: [
                                (
                                    vertex: 0,
                                    offset: (
                                        x: 39.442939830315616,
                                        y: 31.55433062044417,
                                    ),
                                ),
                                (
                                    vertex: 1,
                                    offset: (
                                        x: 1.126944989778593,
                                        y: -34.93506896285022,
                                    ),
                                ),
                                (
                                    vertex: 2,
                                    offset: (
                                        x: -27.79358472461628,
                                        y: 7.411626248582256,
                                    ),
                                ),
                                (
                                    vertex: 3,
                                    offset: (
                                        x: 84.52053563641209,
                                        y: -2.253907193570721,
                                    ),
                                ),
                            ],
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
        "L_eye-closed": "parts/L_eye-closed.png",
        "L_eye-iris": "parts/L_eye-iris.png",
        "L_eye-light": "parts/L_eye-light.png",
        "L_eye-pupil": "parts/L_eye-pupil.png",
        "L_foot": "parts/L_foot.png",
        "L_wing": "parts/L_wing.png",
        "R_eye-closed": "parts/R_eye-closed.png",
        "R_eye-iris": "parts/R_eye-iris.png",
        "R_eye-light": "parts/R_eye-light.png",
        "R_eye-pupil": "parts/R_eye-pupil.png",
        "R_foot": "parts/R_foot.png",
        "R_wing": "parts/R_wing.png",
        "beak": "parts/beak.png",
        "beak-down": "parts/beak-down.png",
        "body": "parts/body.png",
        "feather-1": "parts/feather-1.png",
        "feather-2": "parts/feather-2.png",
        "feather-3": "parts/feather-3.png",
        "head-base": "parts/head-base.png",
        "leaf-1": "parts/leaf-1.png",
        "leaf-2": "parts/leaf-2.png",
        "leaf-3": "parts/leaf-3.png",
        "leaf-4": "parts/leaf-4.png",
        "leaf-5": "parts/leaf-5.png",
        "leaf-6": "parts/leaf-6.png",
        "leaf-7": "parts/leaf-7.png",
        "wood": "parts/wood.png",
    },
)
`;export{n as default};
