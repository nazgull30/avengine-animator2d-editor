const n=`(
    schema_version: 8,
    name: "Tank",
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
                id: "hull",
                name: "Hull",
                parent: Some("root"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 205.136,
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
                        y: 205.136,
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
                id: "hull_top",
                name: "Upper hull",
                parent: Some("hull"),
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
                id: "turret",
                name: "Turret",
                parent: Some("hull"),
                rest: (
                    translation: (
                        x: -21.721,
                        y: 245.476,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -21.721,
                        y: 245.476,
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
                id: "cannon_mount",
                name: "Gun mount",
                parent: Some("turret"),
                rest: (
                    translation: (
                        x: -235.046,
                        y: 96.073,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -235.046,
                        y: 96.073,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "muzzle",
                name: "Muzzle",
                parent: Some("cannon_mount"),
                rest: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "mg_mount",
                name: "MG mount",
                parent: Some("turret"),
                rest: (
                    translation: (
                        x: -123.73,
                        y: 218.33,
                    ),
                    rotation_rad: 1.5707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -123.73,
                        y: 218.33,
                    ),
                    rotation_rad: 1.5707963267948966,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "mg",
                name: "Machine gun",
                parent: Some("mg_mount"),
                rest: (
                    translation: (
                        x: 91.522,
                        y: -1.032,
                    ),
                    rotation_rad: 1.711609490845799,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 91.522,
                        y: -1.032,
                    ),
                    rotation_rad: 1.711609490845799,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "antenna",
                name: "Antenna",
                parent: Some("turret"),
                rest: (
                    translation: (
                        x: 164.61,
                        y: 202.53,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 164.61,
                        y: 202.53,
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
                id: "tracks",
                name: "Running gear",
                parent: Some("root"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 195.136,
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
                        y: 195.136,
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
                id: "wheel_big_l",
                name: "Big wheel L",
                parent: Some("axle_wheel_big_l"),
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
                id: "wheel_big_r",
                name: "Big wheel R",
                parent: Some("axle_wheel_big_r"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 1.14493598930828,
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
                    rotation_rad: 1.14493598930828,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "wheel_mid_1",
                name: "Road wheel 1",
                parent: Some("axle_wheel_mid_1"),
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
                id: "wheel_mid_2",
                name: "Road wheel 2",
                parent: Some("axle_wheel_mid_2"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 1.6231562043547263,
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
                    rotation_rad: 1.6231562043547263,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "wheel_mid_3",
                name: "Road wheel 3",
                parent: Some("axle_wheel_mid_3"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: -1.5533430342749532,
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
                    rotation_rad: -1.5533430342749532,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "wheel_mid_4",
                name: "Road wheel 4",
                parent: Some("axle_wheel_mid_4"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 1.6231562043547263,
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
                    rotation_rad: 1.6231562043547263,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "roller_l",
                name: "Return roller L",
                parent: Some("axle_roller_l"),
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
                id: "roller_r",
                name: "Return roller R",
                parent: Some("axle_roller_r"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 0.9581857593448868,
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
                    rotation_rad: 0.9581857593448868,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_01",
                name: "Tread link 1",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: -1.17725,
                        y: 150.832026,
                    ),
                    rotation_rad: -2.742069481392204,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -1.17725,
                        y: 150.832026,
                    ),
                    rotation_rad: -2.742069481392204,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_02",
                name: "Tread link 2",
                parent: Some("tread_01"),
                rest: (
                    translation: (
                        x: 81.45023009155304,
                        y: 0.0,
                    ),
                    rotation_rad: -0.1720742208746722,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45023009155304,
                        y: 0.0,
                    ),
                    rotation_rad: -0.1720742208746722,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_03",
                name: "Tread link 3",
                parent: Some("tread_02"),
                rest: (
                    translation: (
                        x: 81.45081990870013,
                        y: 0.0,
                    ),
                    rotation_rad: -0.3595018485775182,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45081990870013,
                        y: 0.0,
                    ),
                    rotation_rad: -0.3595018485775182,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_04",
                name: "Tread link 4",
                parent: Some("tread_03"),
                rest: (
                    translation: (
                        x: 81.45024564639104,
                        y: 0.0,
                    ),
                    rotation_rad: -0.2528258838306562,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45024564639104,
                        y: 0.0,
                    ),
                    rotation_rad: -0.2528258838306562,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_05",
                name: "Tread link 5",
                parent: Some("tread_04"),
                rest: (
                    translation: (
                        x: 81.4457469560416,
                        y: 8.526512829121202e-14,
                    ),
                    rotation_rad: 0.5149642309663063,
                    scale: (
                        x: 0.9999999999999996,
                        y: 0.9999999999999998,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.4457469560416,
                        y: 8.526512829121202e-14,
                    ),
                    rotation_rad: 0.5149642309663063,
                    scale: (
                        x: 0.9999999999999996,
                        y: 0.9999999999999998,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_06",
                name: "Tread link 6",
                parent: Some("tread_05"),
                rest: (
                    translation: (
                        x: 81.44744021055243,
                        y: 0.0,
                    ),
                    rotation_rad: 0.1667657721433299,
                    scale: (
                        x: 1.0,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44744021055243,
                        y: 0.0,
                    ),
                    rotation_rad: 0.1667657721433299,
                    scale: (
                        x: 1.0,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_07",
                name: "Tread link 7",
                parent: Some("tread_06"),
                rest: (
                    translation: (
                        x: 81.44643103004734,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: -0.34527442343468906,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44643103004734,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: -0.34527442343468906,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_08",
                name: "Tread link 8",
                parent: Some("tread_07"),
                rest: (
                    translation: (
                        x: 81.44968042295534,
                        y: 0.0,
                    ),
                    rotation_rad: 0.3615872241743397,
                    scale: (
                        x: 0.9999999999999996,
                        y: 0.9999999999999994,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44968042295534,
                        y: 0.0,
                    ),
                    rotation_rad: 0.3615872241743397,
                    scale: (
                        x: 0.9999999999999996,
                        y: 0.9999999999999994,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_09",
                name: "Tread link 9",
                parent: Some("tread_08"),
                rest: (
                    translation: (
                        x: 81.44980881889546,
                        y: 0.0,
                    ),
                    rotation_rad: 0.964113941327956,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44980881889546,
                        y: 0.0,
                    ),
                    rotation_rad: 0.964113941327956,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_10",
                name: "Tread link 10",
                parent: Some("tread_09"),
                rest: (
                    translation: (
                        x: 81.44613403380136,
                        y: 3.410605131648481e-13,
                    ),
                    rotation_rad: 0.832381458026528,
                    scale: (
                        x: 1.0,
                        y: 0.9999999999999998,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44613403380136,
                        y: 3.410605131648481e-13,
                    ),
                    rotation_rad: 0.832381458026528,
                    scale: (
                        x: 1.0,
                        y: 0.9999999999999998,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_11",
                name: "Tread link 11",
                parent: Some("tread_10"),
                rest: (
                    translation: (
                        x: 81.45045370884782,
                        y: 0.0,
                    ),
                    rotation_rad: 0.2748845147215718,
                    scale: (
                        x: 1.0000000000000004,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45045370884782,
                        y: 0.0,
                    ),
                    rotation_rad: 0.2748845147215718,
                    scale: (
                        x: 1.0000000000000004,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_12",
                name: "Tread link 12",
                parent: Some("tread_11"),
                rest: (
                    translation: (
                        x: 81.44947675189002,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: 0.15640918312789334,
                    scale: (
                        x: 0.9999999999999998,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44947675189002,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: 0.15640918312789334,
                    scale: (
                        x: 0.9999999999999998,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_13",
                name: "Tread link 13",
                parent: Some("tread_12"),
                rest: (
                    translation: (
                        x: 81.44893713652243,
                        y: -2.8421709430404014e-14,
                    ),
                    rotation_rad: 0.3432823554243326,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44893713652243,
                        y: -2.8421709430404014e-14,
                    ),
                    rotation_rad: 0.3432823554243326,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_14",
                name: "Tread link 14",
                parent: Some("tread_13"),
                rest: (
                    translation: (
                        x: 81.44708474890905,
                        y: 0.0,
                    ),
                    rotation_rad: 0.26823162364876013,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44708474890905,
                        y: 0.0,
                    ),
                    rotation_rad: 0.26823162364876013,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_15",
                name: "Tread link 15",
                parent: Some("tread_14"),
                rest: (
                    translation: (
                        x: 81.45025719215408,
                        y: -2.8421709430404014e-14,
                    ),
                    rotation_rad: -0.010763059783545748,
                    scale: (
                        x: 1.0,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45025719215408,
                        y: -2.8421709430404014e-14,
                    ),
                    rotation_rad: -0.010763059783545748,
                    scale: (
                        x: 1.0,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_16",
                name: "Tread link 16",
                parent: Some("tread_15"),
                rest: (
                    translation: (
                        x: 81.44872992493146,
                        y: 2.8421709430404014e-14,
                    ),
                    rotation_rad: -0.012420776208199862,
                    scale: (
                        x: 1.0,
                        y: 0.9999999999999998,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44872992493146,
                        y: 2.8421709430404014e-14,
                    ),
                    rotation_rad: -0.012420776208199862,
                    scale: (
                        x: 1.0,
                        y: 0.9999999999999998,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_17",
                name: "Tread link 17",
                parent: Some("tread_16"),
                rest: (
                    translation: (
                        x: 81.45079399162972,
                        y: -2.8421709430404014e-14,
                    ),
                    rotation_rad: 0.012346747792437806,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45079399162972,
                        y: -2.8421709430404014e-14,
                    ),
                    rotation_rad: 0.012346747792437806,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_18",
                name: "Tread link 18",
                parent: Some("tread_17"),
                rest: (
                    translation: (
                        x: 81.44862686015416,
                        y: 0.0,
                    ),
                    rotation_rad: -0.012343973878923688,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44862686015416,
                        y: 0.0,
                    ),
                    rotation_rad: -0.012343973878923688,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_19",
                name: "Tread link 19",
                parent: Some("tread_18"),
                rest: (
                    translation: (
                        x: 81.45086973541505,
                        y: 1.7763568394002505e-15,
                    ),
                    rotation_rad: 0.012166632620067447,
                    scale: (
                        x: 0.9999999999999998,
                        y: 0.9999999999999998,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45086973541505,
                        y: 1.7763568394002505e-15,
                    ),
                    rotation_rad: 0.012166632620067447,
                    scale: (
                        x: 0.9999999999999998,
                        y: 0.9999999999999998,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_20",
                name: "Tread link 20",
                parent: Some("tread_19"),
                rest: (
                    translation: (
                        x: 81.44854407916104,
                        y: -1.7763568394002505e-15,
                    ),
                    rotation_rad: 0.012391863166155688,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44854407916104,
                        y: -1.7763568394002505e-15,
                    ),
                    rotation_rad: 0.012391863166155688,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_21",
                name: "Tread link 21",
                parent: Some("tread_20"),
                rest: (
                    translation: (
                        x: 81.45090357495182,
                        y: -1.7763568394002505e-15,
                    ),
                    rotation_rad: 3.883522488049929e-5,
                    scale: (
                        x: 1.0,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45090357495182,
                        y: -1.7763568394002505e-15,
                    ),
                    rotation_rad: 3.883522488049929e-5,
                    scale: (
                        x: 1.0,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_22",
                name: "Tread link 22",
                parent: Some("tread_21"),
                rest: (
                    translation: (
                        x: 81.44887766986437,
                        y: 1.7763568394002505e-15,
                    ),
                    rotation_rad: -0.012123541809621932,
                    scale: (
                        x: 0.9999999999999998,
                        y: 0.9999999999999996,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44887766986437,
                        y: 1.7763568394002505e-15,
                    ),
                    rotation_rad: -0.012123541809621932,
                    scale: (
                        x: 0.9999999999999998,
                        y: 0.9999999999999996,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_23",
                name: "Tread link 23",
                parent: Some("tread_22"),
                rest: (
                    translation: (
                        x: 81.45061403246683,
                        y: 1.7763568394002505e-15,
                    ),
                    rotation_rad: -0.01559765849270925,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45061403246683,
                        y: 1.7763568394002505e-15,
                    ),
                    rotation_rad: -0.01559765849270925,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_24",
                name: "Tread link 24",
                parent: Some("tread_23"),
                rest: (
                    translation: (
                        x: 81.45002475044294,
                        y: 0.0,
                    ),
                    rotation_rad: 0.3857924911675564,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45002475044294,
                        y: 0.0,
                    ),
                    rotation_rad: 0.3857924911675564,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_25",
                name: "Tread link 25",
                parent: Some("tread_24"),
                rest: (
                    translation: (
                        x: 81.45012924295884,
                        y: 0.0,
                    ),
                    rotation_rad: 0.20100924717895727,
                    scale: (
                        x: 0.9999999999999998,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45012924295884,
                        y: 0.0,
                    ),
                    rotation_rad: 0.20100924717895727,
                    scale: (
                        x: 0.9999999999999998,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_26",
                name: "Tread link 26",
                parent: Some("tread_25"),
                rest: (
                    translation: (
                        x: 81.45018332270388,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: 0.11383592275921538,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.45018332270388,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: 0.11383592275921538,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_27",
                name: "Tread link 27",
                parent: Some("tread_26"),
                rest: (
                    translation: (
                        x: 81.4498470230285,
                        y: 0.0,
                    ),
                    rotation_rad: 0.4427960505952574,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.4498470230285,
                        y: 0.0,
                    ),
                    rotation_rad: 0.4427960505952574,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_28",
                name: "Tread link 28",
                parent: Some("tread_27"),
                rest: (
                    translation: (
                        x: 81.4480836317777,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: 0.8567712363796067,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.4480836317777,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: 0.8567712363796067,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_29",
                name: "Tread link 29",
                parent: Some("tread_28"),
                rest: (
                    translation: (
                        x: 81.44647253245509,
                        y: 1.1368683772161605e-13,
                    ),
                    rotation_rad: 0.9113316241448342,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44647253245509,
                        y: 1.1368683772161605e-13,
                    ),
                    rotation_rad: 0.9113316241448342,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_30",
                name: "Tread link 30",
                parent: Some("tread_29"),
                rest: (
                    translation: (
                        x: 81.44552566144745,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: 0.27357126795578535,
                    scale: (
                        x: 0.9999999999999996,
                        y: 0.9999999999999996,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44552566144745,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: 0.27357126795578535,
                    scale: (
                        x: 0.9999999999999996,
                        y: 0.9999999999999996,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_31",
                name: "Tread link 31",
                parent: Some("tread_30"),
                rest: (
                    translation: (
                        x: 81.44744095104096,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: -0.4561254689095248,
                    scale: (
                        x: 1.0000000000000004,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44744095104096,
                        y: -5.684341886080803e-14,
                    ),
                    rotation_rad: -0.4561254689095248,
                    scale: (
                        x: 1.0000000000000004,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_32",
                name: "Tread link 32",
                parent: Some("tread_31"),
                rest: (
                    translation: (
                        x: 81.44846055664752,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: 0.37522516235736714,
                    scale: (
                        x: 0.9999999999999996,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44846055664752,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: 0.37522516235736714,
                    scale: (
                        x: 0.9999999999999996,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "puff_1",
                name: "Muzzle smoke 1",
                parent: Some("cannon_mount"),
                rest: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "puff_2",
                name: "Muzzle smoke 2",
                parent: Some("cannon_mount"),
                rest: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "puff_3",
                name: "Muzzle smoke 3",
                parent: Some("cannon_mount"),
                rest: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "puff_4",
                name: "Muzzle smoke 4",
                parent: Some("cannon_mount"),
                rest: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "puff_5",
                name: "Muzzle smoke 5",
                parent: Some("cannon_mount"),
                rest: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 946.68,
                        y: 0.0,
                    ),
                    rotation_rad: 3.141592653589793,
                    scale: (
                        x: 0.0,
                        y: 0.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "mantlet",
                name: "Barrel collar",
                parent: Some("turret"),
                rest: (
                    translation: (
                        x: -235.046,
                        y: 96.073,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -235.046,
                        y: 96.073,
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
                id: "tread_33",
                name: "Tread link 33",
                parent: Some("tread_32"),
                rest: (
                    translation: (
                        x: 81.4502621690055,
                        y: 0.0,
                    ),
                    rotation_rad: 0.6073182048921308,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.4502621690055,
                        y: 0.0,
                    ),
                    rotation_rad: 0.6073182048921308,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_34",
                name: "Tread link 34",
                parent: Some("tread_33"),
                rest: (
                    translation: (
                        x: 81.44968129203335,
                        y: -8.526512829121202e-14,
                    ),
                    rotation_rad: -0.49305841786295446,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44968129203335,
                        y: -8.526512829121202e-14,
                    ),
                    rotation_rad: -0.49305841786295446,
                    scale: (
                        x: 1.0000000000000002,
                        y: 1.0000000000000002,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_35",
                name: "Tread link 35",
                parent: Some("tread_34"),
                rest: (
                    translation: (
                        x: 81.44745724101222,
                        y: 0.0,
                    ),
                    rotation_rad: -0.3166312741338022,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44745724101222,
                        y: 0.0,
                    ),
                    rotation_rad: -0.3166312741338022,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "tread_36",
                name: "Tread link 36",
                parent: Some("tread_35"),
                rest: (
                    translation: (
                        x: 81.44661325680578,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: -0.17142067708676303,
                    scale: (
                        x: 1.0,
                        y: 0.9999999999999998,
                    ),
                ),
                local: (
                    translation: (
                        x: 81.44661325680578,
                        y: 5.684341886080803e-14,
                    ),
                    rotation_rad: -0.17142067708676303,
                    scale: (
                        x: 1.0,
                        y: 0.9999999999999998,
                    ),
                ),
                length: None,
            ),
            (
                id: "axle_wheel_big_l",
                name: "Axle wheel_big_l",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: -549.624,
                        y: 14.4,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -549.624,
                        y: 14.4,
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
                id: "axle_wheel_mid_1",
                name: "Axle wheel_mid_1",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: -410.573,
                        y: -114.56,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -410.573,
                        y: -114.56,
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
                id: "axle_wheel_mid_2",
                name: "Axle wheel_mid_2",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: -246.953,
                        y: -114.56,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -246.953,
                        y: -114.56,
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
                id: "axle_wheel_mid_3",
                name: "Axle wheel_mid_3",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: -82.727,
                        y: -114.56,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -82.727,
                        y: -114.56,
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
                id: "axle_wheel_mid_4",
                name: "Axle wheel_mid_4",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: 80.893,
                        y: -114.56,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 80.893,
                        y: -114.56,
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
                id: "axle_wheel_mid_5",
                name: "Axle wheel_mid_5",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: 244.513,
                        y: -114.56,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 244.513,
                        y: -114.56,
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
                id: "wheel_mid_5",
                name: "wheel_mid_5",
                parent: Some("axle_wheel_mid_5"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: -1.5533430342749532,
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
                    rotation_rad: -1.5533430342749532,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "axle_wheel_mid_6",
                name: "Axle wheel_mid_6",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: 408.739,
                        y: -114.56,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 408.739,
                        y: -114.56,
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
                id: "wheel_mid_6",
                name: "wheel_mid_6",
                parent: Some("axle_wheel_mid_6"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: -2.663372438543347,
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
                    rotation_rad: -2.663372438543347,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "axle_wheel_big_r",
                name: "Axle wheel_big_r",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: 547.337,
                        y: 14.4,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 547.337,
                        y: 14.4,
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
                id: "axle_roller_l",
                name: "Axle roller_l",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: -337.39,
                        y: 109.431,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: -337.39,
                        y: 109.431,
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
                id: "axle_roller_c",
                name: "Axle roller_c",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: 0.089,
                        y: 109.431,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 0.089,
                        y: 109.431,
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
                id: "roller_c",
                name: "roller_c",
                parent: Some("axle_roller_c"),
                rest: (
                    translation: (
                        x: 0.0,
                        y: 0.0,
                    ),
                    rotation_rad: 1.5184364492350666,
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
                    rotation_rad: 1.5184364492350666,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                length: None,
            ),
            (
                id: "axle_roller_r",
                name: "Axle roller_r",
                parent: Some("tracks"),
                rest: (
                    translation: (
                        x: 334.686,
                        y: 109.431,
                    ),
                    rotation_rad: 0.0,
                    scale: (
                        x: 1.0,
                        y: 1.0,
                    ),
                ),
                local: (
                    translation: (
                        x: 334.686,
                        y: 109.431,
                    ),
                    rotation_rad: 0.0,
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
            id: "slot.hull_shadow",
            name: "Hull shadow",
            bone: "hull",
            layer: "base",
            default_attachment: Some("tank-shadow"),
            draw_order: 0,
        ),
        (
            id: "slot.hull_lower",
            name: "Lower hull",
            bone: "hull",
            layer: "base",
            default_attachment: Some("tank-bottom"),
            draw_order: 1,
        ),
        (
            id: "slot.tread_01",
            name: "Tread 1",
            bone: "tread_01",
            layer: "base",
            default_attachment: Some("tread.1"),
            draw_order: 93,
        ),
        (
            id: "slot.tread_02",
            name: "Tread 2",
            bone: "tread_02",
            layer: "base",
            default_attachment: Some("tread.2"),
            draw_order: 94,
        ),
        (
            id: "slot.tread_03",
            name: "Tread 3",
            bone: "tread_03",
            layer: "base",
            default_attachment: Some("tread.3"),
            draw_order: 95,
        ),
        (
            id: "slot.tread_04",
            name: "Tread 4",
            bone: "tread_04",
            layer: "base",
            default_attachment: Some("tread.4"),
            draw_order: 96,
        ),
        (
            id: "slot.tread_05",
            name: "Tread 5",
            bone: "tread_05",
            layer: "base",
            default_attachment: Some("tread.5"),
            draw_order: 97,
        ),
        (
            id: "slot.tread_06",
            name: "Tread 6",
            bone: "tread_06",
            layer: "base",
            default_attachment: Some("tread.6"),
            draw_order: 98,
        ),
        (
            id: "slot.tread_07",
            name: "Tread 7",
            bone: "tread_07",
            layer: "base",
            default_attachment: Some("tread.7"),
            draw_order: 99,
        ),
        (
            id: "slot.tread_08",
            name: "Tread 8",
            bone: "tread_08",
            layer: "base",
            default_attachment: Some("tread.8"),
            draw_order: 100,
        ),
        (
            id: "slot.tread_09",
            name: "Tread 9",
            bone: "tread_09",
            layer: "base",
            default_attachment: Some("tread.9"),
            draw_order: 101,
        ),
        (
            id: "slot.tread_10",
            name: "Tread 10",
            bone: "tread_10",
            layer: "base",
            default_attachment: Some("tread.10"),
            draw_order: 102,
        ),
        (
            id: "slot.tread_11",
            name: "Tread 11",
            bone: "tread_11",
            layer: "base",
            default_attachment: Some("tread.11"),
            draw_order: 103,
        ),
        (
            id: "slot.tread_12",
            name: "Tread 12",
            bone: "tread_12",
            layer: "base",
            default_attachment: Some("tread.12"),
            draw_order: 104,
        ),
        (
            id: "slot.tread_13",
            name: "Tread 13",
            bone: "tread_13",
            layer: "base",
            default_attachment: Some("tread.13"),
            draw_order: 105,
        ),
        (
            id: "slot.tread_14",
            name: "Tread 14",
            bone: "tread_14",
            layer: "base",
            default_attachment: Some("tread.14"),
            draw_order: 106,
        ),
        (
            id: "slot.tread_15",
            name: "Tread 15",
            bone: "tread_15",
            layer: "base",
            default_attachment: Some("tread.15"),
            draw_order: 107,
        ),
        (
            id: "slot.tread_16",
            name: "Tread 16",
            bone: "tread_16",
            layer: "base",
            default_attachment: Some("tread.16"),
            draw_order: 108,
        ),
        (
            id: "slot.tread_17",
            name: "Tread 17",
            bone: "tread_17",
            layer: "base",
            default_attachment: Some("tread.17"),
            draw_order: 109,
        ),
        (
            id: "slot.tread_18",
            name: "Tread 18",
            bone: "tread_18",
            layer: "base",
            default_attachment: Some("tread.18"),
            draw_order: 110,
        ),
        (
            id: "slot.tread_19",
            name: "Tread 19",
            bone: "tread_19",
            layer: "base",
            default_attachment: Some("tread.19"),
            draw_order: 111,
        ),
        (
            id: "slot.tread_20",
            name: "Tread 20",
            bone: "tread_20",
            layer: "base",
            default_attachment: Some("tread.20"),
            draw_order: 112,
        ),
        (
            id: "slot.tread_21",
            name: "Tread 21",
            bone: "tread_21",
            layer: "base",
            default_attachment: Some("tread.21"),
            draw_order: 113,
        ),
        (
            id: "slot.tread_22",
            name: "Tread 22",
            bone: "tread_22",
            layer: "base",
            default_attachment: Some("tread.22"),
            draw_order: 114,
        ),
        (
            id: "slot.tread_23",
            name: "Tread 23",
            bone: "tread_23",
            layer: "base",
            default_attachment: Some("tread.23"),
            draw_order: 115,
        ),
        (
            id: "slot.tread_24",
            name: "Tread 24",
            bone: "tread_24",
            layer: "base",
            default_attachment: Some("tread.24"),
            draw_order: 116,
        ),
        (
            id: "slot.tread_25",
            name: "Tread 25",
            bone: "tread_25",
            layer: "base",
            default_attachment: Some("tread.25"),
            draw_order: 117,
        ),
        (
            id: "slot.tread_26",
            name: "Tread 26",
            bone: "tread_26",
            layer: "base",
            default_attachment: Some("tread.26"),
            draw_order: 118,
        ),
        (
            id: "slot.tread_27",
            name: "Tread 27",
            bone: "tread_27",
            layer: "base",
            default_attachment: Some("tread.27"),
            draw_order: 119,
        ),
        (
            id: "slot.tread_28",
            name: "Tread 28",
            bone: "tread_28",
            layer: "base",
            default_attachment: Some("tread.28"),
            draw_order: 120,
        ),
        (
            id: "slot.tread_29",
            name: "Tread 29",
            bone: "tread_29",
            layer: "base",
            default_attachment: Some("tread.29"),
            draw_order: 121,
        ),
        (
            id: "slot.tread_30",
            name: "Tread 30",
            bone: "tread_30",
            layer: "base",
            default_attachment: Some("tread.30"),
            draw_order: 122,
        ),
        (
            id: "slot.tread_31",
            name: "Tread 31",
            bone: "tread_31",
            layer: "base",
            default_attachment: Some("tread.31"),
            draw_order: 123,
        ),
        (
            id: "slot.tread_32",
            name: "Tread 32",
            bone: "tread_32",
            layer: "base",
            default_attachment: Some("tread.32"),
            draw_order: 124,
        ),
        (
            id: "slot.wheel_big_l",
            name: "Big wheel L",
            bone: "wheel_big_l",
            layer: "base",
            default_attachment: Some("wheel-big.wheel_big_l"),
            draw_order: 74,
        ),
        (
            id: "slot.wheel_big_r",
            name: "Big wheel R",
            bone: "wheel_big_r",
            layer: "base",
            default_attachment: Some("wheel-big.wheel_big_r"),
            draw_order: 81,
        ),
        (
            id: "slot.wheel_mid_1",
            name: "Road wheel 1",
            bone: "wheel_mid_1",
            layer: "base",
            default_attachment: Some("wheel-mid.wheel_mid_1"),
            draw_order: 75,
        ),
        (
            id: "slot.wheel_mid_2",
            name: "Road wheel 2",
            bone: "wheel_mid_2",
            layer: "base",
            default_attachment: Some("wheel-mid.wheel_mid_2"),
            draw_order: 76,
        ),
        (
            id: "slot.wheel_mid_3",
            name: "Road wheel 3",
            bone: "wheel_mid_3",
            layer: "base",
            default_attachment: Some("wheel-mid.wheel_mid_3"),
            draw_order: 77,
        ),
        (
            id: "slot.wheel_mid_4",
            name: "Road wheel 4",
            bone: "wheel_mid_4",
            layer: "base",
            default_attachment: Some("wheel-mid.wheel_mid_4"),
            draw_order: 78,
        ),
        (
            id: "slot.roller_l",
            name: "Return roller L",
            bone: "roller_l",
            layer: "base",
            default_attachment: Some("wheel-small.roller_l"),
            draw_order: 82,
        ),
        (
            id: "slot.roller_r",
            name: "Return roller R",
            bone: "roller_r",
            layer: "base",
            default_attachment: Some("wheel-small.roller_r"),
            draw_order: 84,
        ),
        (
            id: "slot.overlay.wheel_big_l",
            name: "Big wheel L rim",
            bone: "axle_wheel_big_l",
            layer: "base",
            default_attachment: Some("wheel-big-overlay.wheel_big_l"),
            draw_order: 85,
            blend_mode: multiply,
        ),
        (
            id: "slot.overlay.wheel_big_r",
            name: "Big wheel R rim",
            bone: "axle_wheel_big_r",
            layer: "base",
            default_attachment: Some("wheel-big-overlay.wheel_big_r"),
            draw_order: 92,
            blend_mode: multiply,
        ),
        (
            id: "slot.overlay.wheel_mid_1",
            name: "Road wheel 1 rim",
            bone: "axle_wheel_mid_1",
            layer: "base",
            default_attachment: Some("wheel-mid-overlay.wheel_mid_1"),
            draw_order: 86,
            blend_mode: multiply,
        ),
        (
            id: "slot.overlay.wheel_mid_2",
            name: "Road wheel 2 rim",
            bone: "axle_wheel_mid_2",
            layer: "base",
            default_attachment: Some("wheel-mid-overlay.wheel_mid_2"),
            draw_order: 87,
            blend_mode: multiply,
        ),
        (
            id: "slot.overlay.wheel_mid_3",
            name: "Road wheel 3 rim",
            bone: "axle_wheel_mid_3",
            layer: "base",
            default_attachment: Some("wheel-mid-overlay.wheel_mid_3"),
            draw_order: 88,
            blend_mode: multiply,
        ),
        (
            id: "slot.overlay.wheel_mid_4",
            name: "Road wheel 4 rim",
            bone: "axle_wheel_mid_4",
            layer: "base",
            default_attachment: Some("wheel-mid-overlay.wheel_mid_4"),
            draw_order: 89,
            blend_mode: multiply,
        ),
        (
            id: "slot.hull_top",
            name: "Upper hull plate",
            bone: "hull_top",
            layer: "base",
            default_attachment: Some("tank-top"),
            draw_order: 131,
        ),
        (
            id: "slot.turret",
            name: "Turret",
            bone: "turret",
            layer: "base",
            default_attachment: Some("tank-guntower"),
            draw_order: 132,
        ),
        (
            id: "slot.mg_mount",
            name: "MG mount",
            bone: "mg_mount",
            layer: "base",
            default_attachment: Some("tank-mg-mount"),
            draw_order: 130,
        ),
        (
            id: "slot.mg",
            name: "Machine gun",
            bone: "mg",
            layer: "base",
            default_attachment: Some("tank-mg"),
            draw_order: 129,
        ),
        (
            id: "slot.cannon",
            name: "Cannon",
            bone: "cannon_mount",
            layer: "base",
            default_attachment: Some("tank-cannon"),
            draw_order: 133,
        ),
        (
            id: "slot.flash",
            name: "Muzzle flash",
            bone: "muzzle",
            layer: "base",
            default_attachment: Some("fx-flash"),
            draw_order: 141,
            blend_mode: additive,
        ),
        (
            id: "slot.puff_1",
            name: "Muzzle smoke 1",
            bone: "puff_1",
            layer: "base",
            default_attachment: Some("fx-puff-1"),
            draw_order: 136,
        ),
        (
            id: "slot.puff_2",
            name: "Muzzle smoke 2",
            bone: "puff_2",
            layer: "base",
            default_attachment: Some("fx-puff-2"),
            draw_order: 140,
        ),
        (
            id: "slot.puff_3",
            name: "Muzzle smoke 3",
            bone: "puff_3",
            layer: "base",
            default_attachment: Some("fx-puff-3"),
            draw_order: 139,
        ),
        (
            id: "slot.puff_4",
            name: "Muzzle smoke 4",
            bone: "puff_4",
            layer: "base",
            default_attachment: Some("fx-puff-4"),
            draw_order: 138,
        ),
        (
            id: "slot.puff_5",
            name: "Muzzle smoke 5",
            bone: "puff_5",
            layer: "base",
            default_attachment: Some("fx-puff-5"),
            draw_order: 137,
        ),
        (
            id: "slot.antenna",
            name: "Antenna",
            bone: "antenna",
            layer: "base",
            default_attachment: Some("tank-antenna"),
            draw_order: 135,
        ),
        (
            id: "slot.collar",
            name: "collar",
            bone: "mantlet",
            layer: "base",
            default_attachment: Some("collar"),
            draw_order: 134,
        ),
        (
            id: "slot.lug20.1tread_01",
            name: "lug20.1tread_01",
            bone: "tread_01",
            layer: "base",
            default_attachment: Some("lug20.1tread_01"),
            draw_order: 2,
        ),
        (
            id: "slot.lug60.1tread_01",
            name: "lug60.1tread_01",
            bone: "tread_01",
            layer: "base",
            default_attachment: Some("lug60.1tread_01"),
            draw_order: 3,
        ),
        (
            id: "slot.lug20.1tread_02",
            name: "lug20.1tread_02",
            bone: "tread_02",
            layer: "base",
            default_attachment: Some("lug20.1tread_02"),
            draw_order: 4,
        ),
        (
            id: "slot.lug60.1tread_02",
            name: "lug60.1tread_02",
            bone: "tread_02",
            layer: "base",
            default_attachment: Some("lug60.1tread_02"),
            draw_order: 5,
        ),
        (
            id: "slot.lug20.1tread_03",
            name: "lug20.1tread_03",
            bone: "tread_03",
            layer: "base",
            default_attachment: Some("lug20.1tread_03"),
            draw_order: 6,
        ),
        (
            id: "slot.lug60.1tread_03",
            name: "lug60.1tread_03",
            bone: "tread_03",
            layer: "base",
            default_attachment: Some("lug60.1tread_03"),
            draw_order: 7,
        ),
        (
            id: "slot.lug20.1tread_04",
            name: "lug20.1tread_04",
            bone: "tread_04",
            layer: "base",
            default_attachment: Some("lug20.1tread_04"),
            draw_order: 8,
        ),
        (
            id: "slot.lug60.1tread_04",
            name: "lug60.1tread_04",
            bone: "tread_04",
            layer: "base",
            default_attachment: Some("lug60.1tread_04"),
            draw_order: 9,
        ),
        (
            id: "slot.lug20.1tread_05",
            name: "lug20.1tread_05",
            bone: "tread_05",
            layer: "base",
            default_attachment: Some("lug20.1tread_05"),
            draw_order: 10,
        ),
        (
            id: "slot.lug60.1tread_05",
            name: "lug60.1tread_05",
            bone: "tread_05",
            layer: "base",
            default_attachment: Some("lug60.1tread_05"),
            draw_order: 11,
        ),
        (
            id: "slot.lug20.1tread_06",
            name: "lug20.1tread_06",
            bone: "tread_06",
            layer: "base",
            default_attachment: Some("lug20.1tread_06"),
            draw_order: 12,
        ),
        (
            id: "slot.lug60.1tread_06",
            name: "lug60.1tread_06",
            bone: "tread_06",
            layer: "base",
            default_attachment: Some("lug60.1tread_06"),
            draw_order: 13,
        ),
        (
            id: "slot.lug20.1tread_07",
            name: "lug20.1tread_07",
            bone: "tread_07",
            layer: "base",
            default_attachment: Some("lug20.1tread_07"),
            draw_order: 14,
        ),
        (
            id: "slot.lug60.1tread_07",
            name: "lug60.1tread_07",
            bone: "tread_07",
            layer: "base",
            default_attachment: Some("lug60.1tread_07"),
            draw_order: 15,
        ),
        (
            id: "slot.lug20.1tread_08",
            name: "lug20.1tread_08",
            bone: "tread_08",
            layer: "base",
            default_attachment: Some("lug20.1tread_08"),
            draw_order: 16,
        ),
        (
            id: "slot.lug60.1tread_08",
            name: "lug60.1tread_08",
            bone: "tread_08",
            layer: "base",
            default_attachment: Some("lug60.1tread_08"),
            draw_order: 17,
        ),
        (
            id: "slot.lug20.1tread_09",
            name: "lug20.1tread_09",
            bone: "tread_09",
            layer: "base",
            default_attachment: Some("lug20.1tread_09"),
            draw_order: 18,
        ),
        (
            id: "slot.lug60.1tread_09",
            name: "lug60.1tread_09",
            bone: "tread_09",
            layer: "base",
            default_attachment: Some("lug60.1tread_09"),
            draw_order: 19,
        ),
        (
            id: "slot.lug20.1tread_10",
            name: "lug20.1tread_10",
            bone: "tread_10",
            layer: "base",
            default_attachment: Some("lug20.1tread_10"),
            draw_order: 20,
        ),
        (
            id: "slot.lug60.1tread_10",
            name: "lug60.1tread_10",
            bone: "tread_10",
            layer: "base",
            default_attachment: Some("lug60.1tread_10"),
            draw_order: 21,
        ),
        (
            id: "slot.lug20.1tread_11",
            name: "lug20.1tread_11",
            bone: "tread_11",
            layer: "base",
            default_attachment: Some("lug20.1tread_11"),
            draw_order: 22,
        ),
        (
            id: "slot.lug60.1tread_11",
            name: "lug60.1tread_11",
            bone: "tread_11",
            layer: "base",
            default_attachment: Some("lug60.1tread_11"),
            draw_order: 23,
        ),
        (
            id: "slot.lug20.1tread_12",
            name: "lug20.1tread_12",
            bone: "tread_12",
            layer: "base",
            default_attachment: Some("lug20.1tread_12"),
            draw_order: 24,
        ),
        (
            id: "slot.lug60.1tread_12",
            name: "lug60.1tread_12",
            bone: "tread_12",
            layer: "base",
            default_attachment: Some("lug60.1tread_12"),
            draw_order: 25,
        ),
        (
            id: "slot.lug20.1tread_13",
            name: "lug20.1tread_13",
            bone: "tread_13",
            layer: "base",
            default_attachment: Some("lug20.1tread_13"),
            draw_order: 26,
        ),
        (
            id: "slot.lug60.1tread_13",
            name: "lug60.1tread_13",
            bone: "tread_13",
            layer: "base",
            default_attachment: Some("lug60.1tread_13"),
            draw_order: 27,
        ),
        (
            id: "slot.lug20.1tread_14",
            name: "lug20.1tread_14",
            bone: "tread_14",
            layer: "base",
            default_attachment: Some("lug20.1tread_14"),
            draw_order: 28,
        ),
        (
            id: "slot.lug60.1tread_14",
            name: "lug60.1tread_14",
            bone: "tread_14",
            layer: "base",
            default_attachment: Some("lug60.1tread_14"),
            draw_order: 29,
        ),
        (
            id: "slot.lug20.1tread_15",
            name: "lug20.1tread_15",
            bone: "tread_15",
            layer: "base",
            default_attachment: Some("lug20.1tread_15"),
            draw_order: 30,
        ),
        (
            id: "slot.lug60.1tread_15",
            name: "lug60.1tread_15",
            bone: "tread_15",
            layer: "base",
            default_attachment: Some("lug60.1tread_15"),
            draw_order: 31,
        ),
        (
            id: "slot.lug20.1tread_16",
            name: "lug20.1tread_16",
            bone: "tread_16",
            layer: "base",
            default_attachment: Some("lug20.1tread_16"),
            draw_order: 32,
        ),
        (
            id: "slot.lug60.1tread_16",
            name: "lug60.1tread_16",
            bone: "tread_16",
            layer: "base",
            default_attachment: Some("lug60.1tread_16"),
            draw_order: 33,
        ),
        (
            id: "slot.lug20.1tread_17",
            name: "lug20.1tread_17",
            bone: "tread_17",
            layer: "base",
            default_attachment: Some("lug20.1tread_17"),
            draw_order: 34,
        ),
        (
            id: "slot.lug60.1tread_17",
            name: "lug60.1tread_17",
            bone: "tread_17",
            layer: "base",
            default_attachment: Some("lug60.1tread_17"),
            draw_order: 35,
        ),
        (
            id: "slot.lug20.1tread_18",
            name: "lug20.1tread_18",
            bone: "tread_18",
            layer: "base",
            default_attachment: Some("lug20.1tread_18"),
            draw_order: 36,
        ),
        (
            id: "slot.lug60.1tread_18",
            name: "lug60.1tread_18",
            bone: "tread_18",
            layer: "base",
            default_attachment: Some("lug60.1tread_18"),
            draw_order: 37,
        ),
        (
            id: "slot.lug20.1tread_19",
            name: "lug20.1tread_19",
            bone: "tread_19",
            layer: "base",
            default_attachment: Some("lug20.1tread_19"),
            draw_order: 38,
        ),
        (
            id: "slot.lug60.1tread_19",
            name: "lug60.1tread_19",
            bone: "tread_19",
            layer: "base",
            default_attachment: Some("lug60.1tread_19"),
            draw_order: 39,
        ),
        (
            id: "slot.lug20.1tread_20",
            name: "lug20.1tread_20",
            bone: "tread_20",
            layer: "base",
            default_attachment: Some("lug20.1tread_20"),
            draw_order: 40,
        ),
        (
            id: "slot.lug60.1tread_20",
            name: "lug60.1tread_20",
            bone: "tread_20",
            layer: "base",
            default_attachment: Some("lug60.1tread_20"),
            draw_order: 41,
        ),
        (
            id: "slot.lug20.1tread_21",
            name: "lug20.1tread_21",
            bone: "tread_21",
            layer: "base",
            default_attachment: Some("lug20.1tread_21"),
            draw_order: 42,
        ),
        (
            id: "slot.lug60.1tread_21",
            name: "lug60.1tread_21",
            bone: "tread_21",
            layer: "base",
            default_attachment: Some("lug60.1tread_21"),
            draw_order: 43,
        ),
        (
            id: "slot.lug20.1tread_22",
            name: "lug20.1tread_22",
            bone: "tread_22",
            layer: "base",
            default_attachment: Some("lug20.1tread_22"),
            draw_order: 44,
        ),
        (
            id: "slot.lug60.1tread_22",
            name: "lug60.1tread_22",
            bone: "tread_22",
            layer: "base",
            default_attachment: Some("lug60.1tread_22"),
            draw_order: 45,
        ),
        (
            id: "slot.lug20.1tread_23",
            name: "lug20.1tread_23",
            bone: "tread_23",
            layer: "base",
            default_attachment: Some("lug20.1tread_23"),
            draw_order: 46,
        ),
        (
            id: "slot.lug60.1tread_23",
            name: "lug60.1tread_23",
            bone: "tread_23",
            layer: "base",
            default_attachment: Some("lug60.1tread_23"),
            draw_order: 47,
        ),
        (
            id: "slot.lug20.1tread_24",
            name: "lug20.1tread_24",
            bone: "tread_24",
            layer: "base",
            default_attachment: Some("lug20.1tread_24"),
            draw_order: 48,
        ),
        (
            id: "slot.lug60.1tread_24",
            name: "lug60.1tread_24",
            bone: "tread_24",
            layer: "base",
            default_attachment: Some("lug60.1tread_24"),
            draw_order: 49,
        ),
        (
            id: "slot.lug20.1tread_25",
            name: "lug20.1tread_25",
            bone: "tread_25",
            layer: "base",
            default_attachment: Some("lug20.1tread_25"),
            draw_order: 50,
        ),
        (
            id: "slot.lug60.1tread_25",
            name: "lug60.1tread_25",
            bone: "tread_25",
            layer: "base",
            default_attachment: Some("lug60.1tread_25"),
            draw_order: 51,
        ),
        (
            id: "slot.lug20.1tread_26",
            name: "lug20.1tread_26",
            bone: "tread_26",
            layer: "base",
            default_attachment: Some("lug20.1tread_26"),
            draw_order: 52,
        ),
        (
            id: "slot.lug60.1tread_26",
            name: "lug60.1tread_26",
            bone: "tread_26",
            layer: "base",
            default_attachment: Some("lug60.1tread_26"),
            draw_order: 53,
        ),
        (
            id: "slot.lug20.1tread_27",
            name: "lug20.1tread_27",
            bone: "tread_27",
            layer: "base",
            default_attachment: Some("lug20.1tread_27"),
            draw_order: 54,
        ),
        (
            id: "slot.lug60.1tread_27",
            name: "lug60.1tread_27",
            bone: "tread_27",
            layer: "base",
            default_attachment: Some("lug60.1tread_27"),
            draw_order: 55,
        ),
        (
            id: "slot.lug20.1tread_28",
            name: "lug20.1tread_28",
            bone: "tread_28",
            layer: "base",
            default_attachment: Some("lug20.1tread_28"),
            draw_order: 56,
        ),
        (
            id: "slot.lug60.1tread_28",
            name: "lug60.1tread_28",
            bone: "tread_28",
            layer: "base",
            default_attachment: Some("lug60.1tread_28"),
            draw_order: 57,
        ),
        (
            id: "slot.lug20.1tread_29",
            name: "lug20.1tread_29",
            bone: "tread_29",
            layer: "base",
            default_attachment: Some("lug20.1tread_29"),
            draw_order: 58,
        ),
        (
            id: "slot.lug60.1tread_29",
            name: "lug60.1tread_29",
            bone: "tread_29",
            layer: "base",
            default_attachment: Some("lug60.1tread_29"),
            draw_order: 59,
        ),
        (
            id: "slot.lug20.1tread_30",
            name: "lug20.1tread_30",
            bone: "tread_30",
            layer: "base",
            default_attachment: Some("lug20.1tread_30"),
            draw_order: 60,
        ),
        (
            id: "slot.lug60.1tread_30",
            name: "lug60.1tread_30",
            bone: "tread_30",
            layer: "base",
            default_attachment: Some("lug60.1tread_30"),
            draw_order: 61,
        ),
        (
            id: "slot.lug20.1tread_31",
            name: "lug20.1tread_31",
            bone: "tread_31",
            layer: "base",
            default_attachment: Some("lug20.1tread_31"),
            draw_order: 62,
        ),
        (
            id: "slot.lug60.1tread_31",
            name: "lug60.1tread_31",
            bone: "tread_31",
            layer: "base",
            default_attachment: Some("lug60.1tread_31"),
            draw_order: 63,
        ),
        (
            id: "slot.lug20.1tread_32",
            name: "lug20.1tread_32",
            bone: "tread_32",
            layer: "base",
            default_attachment: Some("lug20.1tread_32"),
            draw_order: 64,
        ),
        (
            id: "slot.lug60.1tread_32",
            name: "lug60.1tread_32",
            bone: "tread_32",
            layer: "base",
            default_attachment: Some("lug60.1tread_32"),
            draw_order: 65,
        ),
        (
            id: "slot.tread_33",
            name: "tread_33",
            bone: "tread_33",
            layer: "base",
            default_attachment: Some("tread_33"),
            draw_order: 125,
        ),
        (
            id: "slot.lug20.1tread_33",
            name: "lug20.1tread_33",
            bone: "tread_33",
            layer: "base",
            default_attachment: Some("lug20.1tread_33"),
            draw_order: 66,
        ),
        (
            id: "slot.lug60.1tread_33",
            name: "lug60.1tread_33",
            bone: "tread_33",
            layer: "base",
            default_attachment: Some("lug60.1tread_33"),
            draw_order: 67,
        ),
        (
            id: "slot.tread_34",
            name: "tread_34",
            bone: "tread_34",
            layer: "base",
            default_attachment: Some("tread_34"),
            draw_order: 126,
        ),
        (
            id: "slot.lug20.1tread_34",
            name: "lug20.1tread_34",
            bone: "tread_34",
            layer: "base",
            default_attachment: Some("lug20.1tread_34"),
            draw_order: 68,
        ),
        (
            id: "slot.lug60.1tread_34",
            name: "lug60.1tread_34",
            bone: "tread_34",
            layer: "base",
            default_attachment: Some("lug60.1tread_34"),
            draw_order: 69,
        ),
        (
            id: "slot.tread_35",
            name: "tread_35",
            bone: "tread_35",
            layer: "base",
            default_attachment: Some("tread_35"),
            draw_order: 127,
        ),
        (
            id: "slot.lug20.1tread_35",
            name: "lug20.1tread_35",
            bone: "tread_35",
            layer: "base",
            default_attachment: Some("lug20.1tread_35"),
            draw_order: 70,
        ),
        (
            id: "slot.lug60.1tread_35",
            name: "lug60.1tread_35",
            bone: "tread_35",
            layer: "base",
            default_attachment: Some("lug60.1tread_35"),
            draw_order: 71,
        ),
        (
            id: "slot.tread_36",
            name: "tread_36",
            bone: "tread_36",
            layer: "base",
            default_attachment: Some("tread_36"),
            draw_order: 128,
        ),
        (
            id: "slot.lug20.1tread_36",
            name: "lug20.1tread_36",
            bone: "tread_36",
            layer: "base",
            default_attachment: Some("lug20.1tread_36"),
            draw_order: 72,
        ),
        (
            id: "slot.lug60.1tread_36",
            name: "lug60.1tread_36",
            bone: "tread_36",
            layer: "base",
            default_attachment: Some("lug60.1tread_36"),
            draw_order: 73,
        ),
        (
            id: "slot.wheel_mid_5",
            name: "wheel_mid_5",
            bone: "wheel_mid_5",
            layer: "base",
            default_attachment: Some("wheel_mid_5"),
            draw_order: 79,
        ),
        (
            id: "slot.overlay.wheel_mid_5",
            name: "overlay.wheel_mid_5",
            bone: "axle_wheel_mid_5",
            layer: "base",
            default_attachment: Some("overlay.wheel_mid_5"),
            draw_order: 90,
            blend_mode: multiply,
        ),
        (
            id: "slot.wheel_mid_6",
            name: "wheel_mid_6",
            bone: "wheel_mid_6",
            layer: "base",
            default_attachment: Some("wheel_mid_6"),
            draw_order: 80,
        ),
        (
            id: "slot.overlay.wheel_mid_6",
            name: "overlay.wheel_mid_6",
            bone: "axle_wheel_mid_6",
            layer: "base",
            default_attachment: Some("overlay.wheel_mid_6"),
            draw_order: 91,
            blend_mode: multiply,
        ),
        (
            id: "slot.roller_c",
            name: "roller_c",
            bone: "roller_c",
            layer: "base",
            default_attachment: Some("roller_c"),
            draw_order: 83,
        ),
    ],
    skins: [
        (
            id: "tank",
            name: "Tank",
            slots: [
                (
                    slot: "slot.hull_shadow",
                    attachments: [
                        (
                            id: "tank-shadow",
                            name: "Hull shadow",
                            pivot: (
                                offset: (
                                    x: -11.435992,
                                    y: -42.88504,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-shadow",
                                region: None,
                                size: (
                                    x: 1291.0,
                                    y: 341.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.hull_lower",
                    attachments: [
                        (
                            id: "tank-bottom",
                            name: "Lower hull",
                            pivot: (
                                offset: (
                                    x: -16.66901,
                                    y: 9.894043,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-bottom",
                                region: None,
                                size: (
                                    x: 1285.0,
                                    y: 276.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.hull_top",
                    attachments: [
                        (
                            id: "tank-top",
                            name: "Upper hull plate",
                            pivot: (
                                offset: (
                                    x: 6.80397,
                                    y: 168.71097,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-top",
                                region: None,
                                size: (
                                    x: 1407.0,
                                    y: 222.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.turret",
                    attachments: [
                        (
                            id: "tank-guntower",
                            name: "Turret",
                            pivot: (
                                offset: (
                                    x: 77.22298,
                                    y: 122.58746,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-guntower",
                                region: None,
                                size: (
                                    x: 730.0,
                                    y: 289.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.cannon",
                    attachments: [
                        (
                            id: "tank-cannon",
                            name: "Cannon",
                            pivot: (
                                offset: (
                                    x: 481.955,
                                    y: -0.02985068,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-cannon",
                                region: None,
                                size: (
                                    x: 931.0,
                                    y: 58.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.mg_mount",
                    attachments: [
                        (
                            id: "tank-mg-mount",
                            name: "MG mount",
                            pivot: (
                                offset: (
                                    x: 47.42395,
                                    y: -1.5359726,
                                ),
                                rotation_rad: -1.5707963267948966,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-mg-mount",
                                region: None,
                                size: (
                                    x: 72.0,
                                    y: 96.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.mg",
                    attachments: [
                        (
                            id: "tank-mg",
                            name: "Machine gun",
                            pivot: (
                                offset: (
                                    x: 44.852,
                                    y: -5.72,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-mg",
                                region: None,
                                size: (
                                    x: 331.0,
                                    y: 57.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.antenna",
                    attachments: [
                        (
                            id: "tank-antenna",
                            name: "Antenna",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 151.5,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tank-antenna",
                                region: None,
                                size: (
                                    x: 22.0,
                                    y: 303.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_01",
                    attachments: [
                        (
                            id: "tread.1",
                            name: "Tread 1",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_02",
                    attachments: [
                        (
                            id: "tread.2",
                            name: "Tread 2",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_03",
                    attachments: [
                        (
                            id: "tread.3",
                            name: "Tread 3",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_04",
                    attachments: [
                        (
                            id: "tread.4",
                            name: "Tread 4",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_05",
                    attachments: [
                        (
                            id: "tread.5",
                            name: "Tread 5",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_06",
                    attachments: [
                        (
                            id: "tread.6",
                            name: "Tread 6",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_07",
                    attachments: [
                        (
                            id: "tread.7",
                            name: "Tread 7",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_08",
                    attachments: [
                        (
                            id: "tread.8",
                            name: "Tread 8",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_09",
                    attachments: [
                        (
                            id: "tread.9",
                            name: "Tread 9",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_10",
                    attachments: [
                        (
                            id: "tread.10",
                            name: "Tread 10",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_11",
                    attachments: [
                        (
                            id: "tread.11",
                            name: "Tread 11",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_12",
                    attachments: [
                        (
                            id: "tread.12",
                            name: "Tread 12",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_13",
                    attachments: [
                        (
                            id: "tread.13",
                            name: "Tread 13",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_14",
                    attachments: [
                        (
                            id: "tread.14",
                            name: "Tread 14",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_15",
                    attachments: [
                        (
                            id: "tread.15",
                            name: "Tread 15",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_16",
                    attachments: [
                        (
                            id: "tread.16",
                            name: "Tread 16",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_17",
                    attachments: [
                        (
                            id: "tread.17",
                            name: "Tread 17",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_18",
                    attachments: [
                        (
                            id: "tread.18",
                            name: "Tread 18",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_19",
                    attachments: [
                        (
                            id: "tread.19",
                            name: "Tread 19",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_20",
                    attachments: [
                        (
                            id: "tread.20",
                            name: "Tread 20",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_21",
                    attachments: [
                        (
                            id: "tread.21",
                            name: "Tread 21",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_22",
                    attachments: [
                        (
                            id: "tread.22",
                            name: "Tread 22",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_23",
                    attachments: [
                        (
                            id: "tread.23",
                            name: "Tread 23",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_24",
                    attachments: [
                        (
                            id: "tread.24",
                            name: "Tread 24",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_25",
                    attachments: [
                        (
                            id: "tread.25",
                            name: "Tread 25",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_26",
                    attachments: [
                        (
                            id: "tread.26",
                            name: "Tread 26",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_27",
                    attachments: [
                        (
                            id: "tread.27",
                            name: "Tread 27",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_28",
                    attachments: [
                        (
                            id: "tread.28",
                            name: "Tread 28",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_29",
                    attachments: [
                        (
                            id: "tread.29",
                            name: "Tread 29",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_30",
                    attachments: [
                        (
                            id: "tread.30",
                            name: "Tread 30",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_31",
                    attachments: [
                        (
                            id: "tread.31",
                            name: "Tread 31",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_32",
                    attachments: [
                        (
                            id: "tread.32",
                            name: "Tread 32",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_big_l",
                    attachments: [
                        (
                            id: "wheel-big.wheel_big_l",
                            name: "wheel-big",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-big",
                                region: None,
                                size: (
                                    x: 191.0,
                                    y: 191.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_big_l",
                    attachments: [
                        (
                            id: "wheel-big-overlay.wheel_big_l",
                            name: "wheel-big-overlay",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-big-overlay",
                                region: None,
                                size: (
                                    x: 186.0,
                                    y: 186.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_big_r",
                    attachments: [
                        (
                            id: "wheel-big.wheel_big_r",
                            name: "wheel-big",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-big",
                                region: None,
                                size: (
                                    x: 191.0,
                                    y: 191.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_big_r",
                    attachments: [
                        (
                            id: "wheel-big-overlay.wheel_big_r",
                            name: "wheel-big-overlay",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-big-overlay",
                                region: None,
                                size: (
                                    x: 186.0,
                                    y: 186.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_mid_1",
                    attachments: [
                        (
                            id: "wheel-mid.wheel_mid_1",
                            name: "wheel-mid",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_mid_1",
                    attachments: [
                        (
                            id: "wheel-mid-overlay.wheel_mid_1",
                            name: "wheel-mid-overlay",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid-overlay",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_mid_2",
                    attachments: [
                        (
                            id: "wheel-mid.wheel_mid_2",
                            name: "wheel-mid",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_mid_2",
                    attachments: [
                        (
                            id: "wheel-mid-overlay.wheel_mid_2",
                            name: "wheel-mid-overlay",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid-overlay",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_mid_3",
                    attachments: [
                        (
                            id: "wheel-mid.wheel_mid_3",
                            name: "wheel-mid",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_mid_3",
                    attachments: [
                        (
                            id: "wheel-mid-overlay.wheel_mid_3",
                            name: "wheel-mid-overlay",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid-overlay",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_mid_4",
                    attachments: [
                        (
                            id: "wheel-mid.wheel_mid_4",
                            name: "wheel-mid",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_mid_4",
                    attachments: [
                        (
                            id: "wheel-mid-overlay.wheel_mid_4",
                            name: "wheel-mid-overlay",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid-overlay",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.roller_l",
                    attachments: [
                        (
                            id: "wheel-small.roller_l",
                            name: "wheel-small",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-small",
                                region: None,
                                size: (
                                    x: 71.0,
                                    y: 71.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.roller_r",
                    attachments: [
                        (
                            id: "wheel-small.roller_r",
                            name: "wheel-small",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-small",
                                region: None,
                                size: (
                                    x: 71.0,
                                    y: 71.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.flash",
                    attachments: [
                        (
                            id: "fx-flash",
                            name: "Muzzle flash",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "smoke-glow",
                                region: None,
                                size: (
                                    x: 100.0,
                                    y: 100.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_1",
                    attachments: [
                        (
                            id: "fx-puff-1",
                            name: "smoke-puff01-bg",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "smoke-puff01-bg",
                                region: None,
                                size: (
                                    x: 184.0,
                                    y: 123.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_2",
                    attachments: [
                        (
                            id: "fx-puff-2",
                            name: "smoke-puff01-fg",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "smoke-puff01-fg",
                                region: None,
                                size: (
                                    x: 175.0,
                                    y: 118.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_3",
                    attachments: [
                        (
                            id: "fx-puff-3",
                            name: "smoke-puff02-fg",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "smoke-puff02-fg",
                                region: None,
                                size: (
                                    x: 184.0,
                                    y: 123.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_4",
                    attachments: [
                        (
                            id: "fx-puff-4",
                            name: "smoke-puff03-fg",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "smoke-puff03-fg",
                                region: None,
                                size: (
                                    x: 184.0,
                                    y: 123.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_5",
                    attachments: [
                        (
                            id: "fx-puff-5",
                            name: "smoke-puff04-fg",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "smoke-puff04-fg",
                                region: None,
                                size: (
                                    x: 155.0,
                                    y: 96.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.collar",
                    attachments: [
                        (
                            id: "collar",
                            name: "collar",
                            pivot: (
                                offset: (
                                    x: -20.0,
                                    y: 6.9,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "cannon-connector",
                                region: None,
                                size: (
                                    x: 112.0,
                                    y: 135.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_01",
                    attachments: [
                        (
                            id: "lug20.1tread_01",
                            name: "lug20.1tread_01",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_01",
                    attachments: [
                        (
                            id: "lug60.1tread_01",
                            name: "lug60.1tread_01",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_02",
                    attachments: [
                        (
                            id: "lug20.1tread_02",
                            name: "lug20.1tread_02",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_02",
                    attachments: [
                        (
                            id: "lug60.1tread_02",
                            name: "lug60.1tread_02",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_03",
                    attachments: [
                        (
                            id: "lug20.1tread_03",
                            name: "lug20.1tread_03",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_03",
                    attachments: [
                        (
                            id: "lug60.1tread_03",
                            name: "lug60.1tread_03",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_04",
                    attachments: [
                        (
                            id: "lug20.1tread_04",
                            name: "lug20.1tread_04",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_04",
                    attachments: [
                        (
                            id: "lug60.1tread_04",
                            name: "lug60.1tread_04",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_05",
                    attachments: [
                        (
                            id: "lug20.1tread_05",
                            name: "lug20.1tread_05",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_05",
                    attachments: [
                        (
                            id: "lug60.1tread_05",
                            name: "lug60.1tread_05",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_06",
                    attachments: [
                        (
                            id: "lug20.1tread_06",
                            name: "lug20.1tread_06",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_06",
                    attachments: [
                        (
                            id: "lug60.1tread_06",
                            name: "lug60.1tread_06",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_07",
                    attachments: [
                        (
                            id: "lug20.1tread_07",
                            name: "lug20.1tread_07",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_07",
                    attachments: [
                        (
                            id: "lug60.1tread_07",
                            name: "lug60.1tread_07",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_08",
                    attachments: [
                        (
                            id: "lug20.1tread_08",
                            name: "lug20.1tread_08",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_08",
                    attachments: [
                        (
                            id: "lug60.1tread_08",
                            name: "lug60.1tread_08",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_09",
                    attachments: [
                        (
                            id: "lug20.1tread_09",
                            name: "lug20.1tread_09",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_09",
                    attachments: [
                        (
                            id: "lug60.1tread_09",
                            name: "lug60.1tread_09",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_10",
                    attachments: [
                        (
                            id: "lug20.1tread_10",
                            name: "lug20.1tread_10",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_10",
                    attachments: [
                        (
                            id: "lug60.1tread_10",
                            name: "lug60.1tread_10",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_11",
                    attachments: [
                        (
                            id: "lug20.1tread_11",
                            name: "lug20.1tread_11",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_11",
                    attachments: [
                        (
                            id: "lug60.1tread_11",
                            name: "lug60.1tread_11",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_12",
                    attachments: [
                        (
                            id: "lug20.1tread_12",
                            name: "lug20.1tread_12",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_12",
                    attachments: [
                        (
                            id: "lug60.1tread_12",
                            name: "lug60.1tread_12",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_13",
                    attachments: [
                        (
                            id: "lug20.1tread_13",
                            name: "lug20.1tread_13",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_13",
                    attachments: [
                        (
                            id: "lug60.1tread_13",
                            name: "lug60.1tread_13",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_14",
                    attachments: [
                        (
                            id: "lug20.1tread_14",
                            name: "lug20.1tread_14",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_14",
                    attachments: [
                        (
                            id: "lug60.1tread_14",
                            name: "lug60.1tread_14",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_15",
                    attachments: [
                        (
                            id: "lug20.1tread_15",
                            name: "lug20.1tread_15",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_15",
                    attachments: [
                        (
                            id: "lug60.1tread_15",
                            name: "lug60.1tread_15",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_16",
                    attachments: [
                        (
                            id: "lug20.1tread_16",
                            name: "lug20.1tread_16",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_16",
                    attachments: [
                        (
                            id: "lug60.1tread_16",
                            name: "lug60.1tread_16",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_17",
                    attachments: [
                        (
                            id: "lug20.1tread_17",
                            name: "lug20.1tread_17",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_17",
                    attachments: [
                        (
                            id: "lug60.1tread_17",
                            name: "lug60.1tread_17",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_18",
                    attachments: [
                        (
                            id: "lug20.1tread_18",
                            name: "lug20.1tread_18",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_18",
                    attachments: [
                        (
                            id: "lug60.1tread_18",
                            name: "lug60.1tread_18",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_19",
                    attachments: [
                        (
                            id: "lug20.1tread_19",
                            name: "lug20.1tread_19",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_19",
                    attachments: [
                        (
                            id: "lug60.1tread_19",
                            name: "lug60.1tread_19",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_20",
                    attachments: [
                        (
                            id: "lug20.1tread_20",
                            name: "lug20.1tread_20",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_20",
                    attachments: [
                        (
                            id: "lug60.1tread_20",
                            name: "lug60.1tread_20",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_21",
                    attachments: [
                        (
                            id: "lug20.1tread_21",
                            name: "lug20.1tread_21",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_21",
                    attachments: [
                        (
                            id: "lug60.1tread_21",
                            name: "lug60.1tread_21",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_22",
                    attachments: [
                        (
                            id: "lug20.1tread_22",
                            name: "lug20.1tread_22",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_22",
                    attachments: [
                        (
                            id: "lug60.1tread_22",
                            name: "lug60.1tread_22",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_23",
                    attachments: [
                        (
                            id: "lug20.1tread_23",
                            name: "lug20.1tread_23",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_23",
                    attachments: [
                        (
                            id: "lug60.1tread_23",
                            name: "lug60.1tread_23",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_24",
                    attachments: [
                        (
                            id: "lug20.1tread_24",
                            name: "lug20.1tread_24",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_24",
                    attachments: [
                        (
                            id: "lug60.1tread_24",
                            name: "lug60.1tread_24",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_25",
                    attachments: [
                        (
                            id: "lug20.1tread_25",
                            name: "lug20.1tread_25",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_25",
                    attachments: [
                        (
                            id: "lug60.1tread_25",
                            name: "lug60.1tread_25",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_26",
                    attachments: [
                        (
                            id: "lug20.1tread_26",
                            name: "lug20.1tread_26",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_26",
                    attachments: [
                        (
                            id: "lug60.1tread_26",
                            name: "lug60.1tread_26",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_27",
                    attachments: [
                        (
                            id: "lug20.1tread_27",
                            name: "lug20.1tread_27",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_27",
                    attachments: [
                        (
                            id: "lug60.1tread_27",
                            name: "lug60.1tread_27",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_28",
                    attachments: [
                        (
                            id: "lug20.1tread_28",
                            name: "lug20.1tread_28",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_28",
                    attachments: [
                        (
                            id: "lug60.1tread_28",
                            name: "lug60.1tread_28",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_29",
                    attachments: [
                        (
                            id: "lug20.1tread_29",
                            name: "lug20.1tread_29",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_29",
                    attachments: [
                        (
                            id: "lug60.1tread_29",
                            name: "lug60.1tread_29",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_30",
                    attachments: [
                        (
                            id: "lug20.1tread_30",
                            name: "lug20.1tread_30",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_30",
                    attachments: [
                        (
                            id: "lug60.1tread_30",
                            name: "lug60.1tread_30",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_31",
                    attachments: [
                        (
                            id: "lug20.1tread_31",
                            name: "lug20.1tread_31",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_31",
                    attachments: [
                        (
                            id: "lug60.1tread_31",
                            name: "lug60.1tread_31",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_32",
                    attachments: [
                        (
                            id: "lug20.1tread_32",
                            name: "lug20.1tread_32",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_32",
                    attachments: [
                        (
                            id: "lug60.1tread_32",
                            name: "lug60.1tread_32",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_33",
                    attachments: [
                        (
                            id: "tread_33",
                            name: "tread_33",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_33",
                    attachments: [
                        (
                            id: "lug20.1tread_33",
                            name: "lug20.1tread_33",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_33",
                    attachments: [
                        (
                            id: "lug60.1tread_33",
                            name: "lug60.1tread_33",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_34",
                    attachments: [
                        (
                            id: "tread_34",
                            name: "tread_34",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_34",
                    attachments: [
                        (
                            id: "lug20.1tread_34",
                            name: "lug20.1tread_34",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_34",
                    attachments: [
                        (
                            id: "lug60.1tread_34",
                            name: "lug60.1tread_34",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_35",
                    attachments: [
                        (
                            id: "tread_35",
                            name: "tread_35",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_35",
                    attachments: [
                        (
                            id: "lug20.1tread_35",
                            name: "lug20.1tread_35",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_35",
                    attachments: [
                        (
                            id: "lug60.1tread_35",
                            name: "lug60.1tread_35",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.tread_36",
                    attachments: [
                        (
                            id: "tread_36",
                            name: "tread_36",
                            pivot: (
                                offset: (
                                    x: 45.473,
                                    y: -8.283,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread",
                                region: None,
                                size: (
                                    x: 96.0,
                                    y: 30.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug20.1tread_36",
                    attachments: [
                        (
                            id: "lug20.1tread_36",
                            name: "lug20.1tread_36",
                            pivot: (
                                offset: (
                                    x: 20.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.lug60.1tread_36",
                    attachments: [
                        (
                            id: "lug60.1tread_36",
                            name: "lug60.1tread_36",
                            pivot: (
                                offset: (
                                    x: 60.1,
                                    y: 12.565,
                                ),
                                rotation_rad: 3.141592653589793,
                            ),
                            kind: (
                                kind: "image",
                                asset: "tread-inside",
                                region: None,
                                size: (
                                    x: 25.0,
                                    y: 28.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_mid_5",
                    attachments: [
                        (
                            id: "wheel_mid_5",
                            name: "wheel_mid_5",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_mid_5",
                    attachments: [
                        (
                            id: "overlay.wheel_mid_5",
                            name: "overlay.wheel_mid_5",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid-overlay",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.wheel_mid_6",
                    attachments: [
                        (
                            id: "wheel_mid_6",
                            name: "wheel_mid_6",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.overlay.wheel_mid_6",
                    attachments: [
                        (
                            id: "overlay.wheel_mid_6",
                            name: "overlay.wheel_mid_6",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-mid-overlay",
                                region: None,
                                size: (
                                    x: 136.0,
                                    y: 136.0,
                                ),
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.roller_c",
                    attachments: [
                        (
                            id: "roller_c",
                            name: "roller_c",
                            pivot: (
                                offset: (
                                    x: 0.0,
                                    y: 0.0,
                                ),
                                rotation_rad: 0.0,
                            ),
                            kind: (
                                kind: "image",
                                asset: "wheel-small",
                                region: None,
                                size: (
                                    x: 71.0,
                                    y: 71.0,
                                ),
                            ),
                        ),
                    ],
                ),
            ],
        ),
    ],
    default_skin: "tank",
    constraints: [
        (
            id: "treads_path",
            name: "Treads path",
            enabled: true,
            blend: 1.0,
            kind: (
                kind: "bone_path",
                chain: [
                    "tread_01",
                    "tread_02",
                    "tread_03",
                    "tread_04",
                    "tread_05",
                    "tread_06",
                    "tread_07",
                    "tread_08",
                    "tread_09",
                    "tread_10",
                    "tread_11",
                    "tread_12",
                    "tread_13",
                    "tread_14",
                    "tread_15",
                    "tread_16",
                    "tread_17",
                    "tread_18",
                    "tread_19",
                    "tread_20",
                    "tread_21",
                    "tread_22",
                    "tread_23",
                    "tread_24",
                    "tread_25",
                    "tread_26",
                    "tread_27",
                    "tread_28",
                    "tread_29",
                    "tread_30",
                    "tread_31",
                    "tread_32",
                    "tread_33",
                    "tread_34",
                    "tread_35",
                    "tread_36",
                ],
                path: (
                    start: (
                        x: -1.1772,
                        y: 345.968,
                    ),
                    segments: [
                        (
                            kind: "cubic",
                            control1: (
                                x: -26.0476,
                                y: 346.3042,
                            ),
                            control2: (
                                x: -50.4815,
                                y: 322.6271,
                            ),
                            to: (
                                x: -76.213,
                                y: 314.2856,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -101.9445,
                                y: 305.9441,
                            ),
                            control2: (
                                x: -128.8836,
                                y: 297.1927,
                            ),
                            to: (
                                x: -155.566,
                                y: 295.919,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -182.2484,
                                y: 294.6453,
                            ),
                            control2: (
                                x: -210.269,
                                y: 299.7597,
                            ),
                            to: (
                                x: -236.3071,
                                y: 306.6435,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -262.3452,
                                y: 313.5274,
                            ),
                            control2: (
                                x: -285.7535,
                                y: 333.8865,
                            ),
                            to: (
                                x: -311.7946,
                                y: 337.2221,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -337.8357,
                                y: 340.5577,
                            ),
                            control2: (
                                x: -366.1133,
                                y: 332.3883,
                            ),
                            to: (
                                x: -392.5539,
                                y: 326.6568,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -418.9945,
                                y: 320.9253,
                            ),
                            control2: (
                                x: -443.8984,
                                y: 306.1464,
                            ),
                            to: (
                                x: -470.4381,
                                y: 302.8328,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -496.9778,
                                y: 299.5192,
                            ),
                            control2: (
                                x: -525.3185,
                                y: 310.3003,
                            ),
                            to: (
                                x: -551.7923,
                                y: 306.7754,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -578.2661,
                                y: 303.2505,
                            ),
                            control2: (
                                x: -612.4386,
                                y: 298.859,
                            ),
                            to: (
                                x: -629.2807,
                                y: 281.6831,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -646.1228,
                                y: 264.5072,
                            ),
                            control2: (
                                x: -655.8836,
                                y: 228.3655,
                            ),
                            to: (
                                x: -652.8448,
                                y: 203.7203,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -649.806,
                                y: 179.0751,
                            ),
                            control2: (
                                x: -627.881,
                                y: 154.7863,
                            ),
                            to: (
                                x: -611.0477,
                                y: 133.8119,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -594.2144,
                                y: 112.8375,
                            ),
                            control2: (
                                x: -572.9108,
                                y: 94.8692,
                            ),
                            to: (
                                x: -551.8448,
                                y: 77.8741,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -530.7788,
                                y: 60.879,
                            ),
                            control2: (
                                x: -508.9778,
                                y: 42.9688,
                            ),
                            to: (
                                x: -484.6515,
                                y: 31.8416,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -460.3252,
                                y: 20.7144,
                            ),
                            control2: (
                                x: -432.5885,
                                y: 14.4186,
                            ),
                            to: (
                                x: -405.8868,
                                y: 11.1112,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -379.1851,
                                y: 7.8038,
                            ),
                            control2: (
                                x: -351.5904,
                                y: 11.8478,
                            ),
                            to: (
                                x: -324.4414,
                                y: 11.9969,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -297.2924,
                                y: 12.146,
                            ),
                            control2: (
                                x: -270.1415,
                                y: 12.1716,
                            ),
                            to: (
                                x: -242.9926,
                                y: 12.006,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -215.8437,
                                y: 11.8404,
                            ),
                            control2: (
                                x: -188.6969,
                                y: 11.17,
                            ),
                            to: (
                                x: -161.548,
                                y: 11.0034,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -134.3991,
                                y: 10.8368,
                            ),
                            control2: (
                                x: -107.2483,
                                y: 11.173,
                            ),
                            to: (
                                x: -80.0994,
                                y: 11.0065,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: -52.9505,
                                y: 10.84,
                            ),
                            control2: (
                                x: -25.8036,
                                y: 10.1731,
                            ),
                            to: (
                                x: 1.3453,
                                y: 10.0041,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 28.4942,
                                y: 9.8351,
                            ),
                            control2: (
                                x: 55.645,
                                y: 9.8283,
                            ),
                            to: (
                                x: 82.7939,
                                y: 9.9927,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 109.9428,
                                y: 10.1571,
                            ),
                            control2: (
                                x: 137.0908,
                                y: 10.6574,
                            ),
                            to: (
                                x: 164.2387,
                                y: 10.9906,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 191.3866,
                                y: 11.3238,
                            ),
                            control2: (
                                x: 218.5325,
                                y: 11.8226,
                            ),
                            to: (
                                x: 245.6814,
                                y: 11.9917,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 272.8303,
                                y: 12.1608,
                            ),
                            control2: (
                                x: 299.9835,
                                y: 12.2125,
                            ),
                            to: (
                                x: 327.132,
                                y: 12.0053,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 354.2805,
                                y: 11.7981,
                            ),
                            control2: (
                                x: 382.3443,
                                y: 6.0445,
                            ),
                            to: (
                                x: 408.5723,
                                y: 10.7485,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 434.8003,
                                y: 15.4525,
                            ),
                            control2: (
                                x: 460.4264,
                                y: 27.9749,
                            ),
                            to: (
                                x: 484.4998,
                                y: 40.2296,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 508.5732,
                                y: 52.4843,
                            ),
                            control2: (
                                x: 531.0828,
                                y: 68.3448,
                            ),
                            to: (
                                x: 553.0125,
                                y: 84.2767,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 574.9422,
                                y: 100.2086,
                            ),
                            control2: (
                                x: 599.7509,
                                y: 114.9647,
                            ),
                            to: (
                                x: 616.0781,
                                y: 135.8209,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 632.4053,
                                y: 156.6771,
                            ),
                            control2: (
                                x: 650.6199,
                                y: 184.7207,
                            ),
                            to: (
                                x: 650.9758,
                                y: 209.414,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 651.3317,
                                y: 234.1073,
                            ),
                            control2: (
                                x: 636.8413,
                                y: 268.2538,
                            ),
                            to: (
                                x: 618.2136,
                                y: 283.9805,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 599.5859,
                                y: 299.7072,
                            ),
                            control2: (
                                x: 565.9463,
                                y: 300.8563,
                            ),
                            to: (
                                x: 539.2098,
                                y: 303.7741,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 512.4733,
                                y: 306.6918,
                            ),
                            control2: (
                                x: 483.7138,
                                y: 296.2335,
                            ),
                            to: (
                                x: 457.7945,
                                y: 301.487,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 431.8753,
                                y: 306.7406,
                            ),
                            control2: (
                                x: 409.6005,
                                y: 328.944,
                            ),
                            to: (
                                x: 383.6943,
                                y: 335.2954,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 357.7881,
                                y: 341.6468,
                            ),
                            control2: (
                                x: 327.4546,
                                y: 346.026,
                            ),
                            to: (
                                x: 302.3576,
                                y: 339.5952,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 277.2606,
                                y: 333.1644,
                            ),
                            control2: (
                                x: 258.202,
                                y: 304.6913,
                            ),
                            to: (
                                x: 233.1121,
                                y: 296.7103,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 208.0222,
                                y: 288.7293,
                            ),
                            control2: (
                                x: 178.5022,
                                y: 289.116,
                            ),
                            to: (
                                x: 151.8184,
                                y: 291.709,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 125.1346,
                                y: 294.302,
                            ),
                            control2: (
                                x: 98.5086,
                                y: 303.225,
                            ),
                            to: (
                                x: 73.0093,
                                y: 312.2682,
                            ),
                        ),
                        (
                            kind: "cubic",
                            control1: (
                                x: 47.51,
                                y: 321.3114,
                            ),
                            control2: (
                                x: 23.6932,
                                y: 345.6318,
                            ),
                            to: (
                                x: -1.1772,
                                y: 345.968,
                            ),
                        ),
                    ],
                    closed: true,
                ),
                spacing: 81.916,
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
        (
            id: "fx",
            name: "Effects",
            visible: true,
            locked: false,
            mask: None,
        ),
    ],
    masks: [],
    clips: [
        (
            id: "drive",
            name: "Drive",
            duration_s: 5.7,
            looping: true,
            mask: None,
            transform_tracks: [
                (
                    node: "hull",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: 0.3664370870655628,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 0.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: 0.9165219651447364,
                                y: 218.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: 8.725387289940452,
                                y: 231.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: 15.985520410703431,
                                y: 275.13599999999997,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: 10.633442912466805,
                                y: 305.13599999999997,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: 6.504212194239091,
                                y: 302.13599999999997,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: -0.40735653838605695,
                                y: 279.13599999999997,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: -11.633118973243455,
                                y: 210.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: -4.070290242969712,
                                y: 197.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 4.476555291199868,
                                y: 199.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: 0.2094241988335696,
                                y: 204.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: (
                                x: 0.10471784116245791,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: -0.33155178388526274,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: -0.33155178388526274,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: 0.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 0.0,
                                y: 205.136,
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
                        (
                            time_s: 0.5,
                            value: -0.07330382858376185,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.10122909661567112,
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
                            time_s: 2.1666666666666665,
                            value: -0.04014257279586958,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: -0.26005405854715513,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: -0.3735004599267865,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: -0.27576202181510406,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: -0.2007128639793479,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: -0.0645771823237902,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: 0.18500490071139897,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: 0.06632251157578452,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: -0.11519173063162572,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: -0.05235987755982989,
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
                        (
                            time_s: 4.333333333333333,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: 0.08726646259971647,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: 0.08726646259971647,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: -0.03141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "cannon_mount",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 3.1869712141416455,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 3.2009338481576006,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 3.1590459461097367,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 3.118903373313867,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: 3.122394031817856,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: 3.2375857624494815,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 3.232349774693499,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: 3.225368457685521,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: 3.2236231284335264,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 3.227113786937515,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: 3.125884690321844,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: 3.092723434533952,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 3.1869712141416455,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: 3.17649923862968,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 3.12413936106985,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: 3.12413936106985,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: 3.01941960595019,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: 3.01941960595019,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: 3.155555287605748,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "mg",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 1.7139133254584316,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 1.7069320084504542,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: 1.6283921921107094,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: 1.5166911199830724,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 1.4206980111233845,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: 1.3753194505715316,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: 1.387536755335492,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 1.3735741213195374,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: 1.5079644737231008,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: 1.7837264955382048,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 1.616174887346749,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: 1.7069320084504542,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "antenna",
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
                            value: 0.038397243543875255,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.16057029118347832,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: -0.0890117918517108,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: -0.10471975511965978,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: 0.17976891295541594,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: -0.2460914245312004,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: -0.04537856055185259,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: -0.05585053606381853,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: -0.2181661564992912,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: -0.26703537555513246,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: 0.12915436464758037,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: 0.09075712110370514,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: -0.25132741228718347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: 0.08726646259971647,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: -0.06981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: -0.13962634015954636,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: 0.22689280275926285,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: 0.08377580409572781,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "wheel_big_l",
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
                            time_s: 0.25,
                            value: 0.09003804545188347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.37702253435731103,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 0.89076718099885,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 1.6689710972195777,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 2.2144772455889092,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 2.759983393958241,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 3.493372490975511,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 4.226761587992779,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 4.86841094353747,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 5.510060299082162,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 6.151709654626853,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 6.773627190313122,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 7.395544725999392,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 8.017462261685662,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 8.63937979737193,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 9.088187723863768,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 9.761387047230912,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 10.434586370598051,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 11.107785693965196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 11.78098501733234,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 12.45418434069948,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 13.015178540851007,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 13.57617274100254,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 14.174572837682812,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 14.772972934363084,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 15.371373031043357,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 16.04456921281784,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 16.717765394592334,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 17.166557613120904,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 17.615349831649475,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 17.951971484481618,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 18.512965684633148,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 18.737369647879067,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 19.130068729577793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 19.522767811276516,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 20.13986300223953,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 20.756958193202532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 21.374053384165546,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 21.991148575128552,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 22.748932139100948,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 23.506715703073336,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 24.264499267045736,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 24.869460056384252,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 25.474420845722772,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 26.079381635061285,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 26.68434242439981,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 27.39542097758883,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 28.10649953077786,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 28.81757808396688,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 29.362906208752516,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 29.90823433353814,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 30.453562458323766,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 31.151341602612597,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 31.41592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 31.41592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9829196301044176,
                                y: 0.9829196301044176,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_mid_1",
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
                            time_s: 0.25,
                            value: 0.12605326363263686,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.5278315481002355,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 1.24707405339839,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 2.3365595361074085,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 3.100268143824473,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 3.8639767515415375,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 4.890721487365714,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 5.917466223189892,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 6.815775320952459,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 7.714084418715027,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 8.612393516477594,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 9.483078066438372,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 10.353762616399148,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 11.224447166359926,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 12.095131716320704,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 12.723462813409276,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 13.665941866123278,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 14.608420918837274,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 15.550899971551274,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 16.493379024265273,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 17.435858076979272,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 18.221249957191414,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 19.006641837403556,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 19.844401972755936,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 20.682162108108315,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 21.519922243460694,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 22.46239689794498,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 23.404871552429267,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 24.03318065836926,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 24.661489764309263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 25.132760078274263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 25.91815195848641,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 26.232317507030697,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 26.78209622140891,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 27.331874935787123,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 28.195808203135336,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 29.059741470483544,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 29.923674737831753,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 30.78760800517997,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 31.84850499474132,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 32.90940198430267,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 33.970298973864026,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 34.817244078937954,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 35.664189184011875,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 36.5111342890858,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 37.35807939415973,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 38.35358936862436,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 39.34909934308901,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 40.34460931755364,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 41.10806869225352,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 41.871528066953395,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 42.63498744165327,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 43.611878243657635,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 43.982297150257104,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 43.982297150257104,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9860170659135704,
                                y: 0.9860170659135704,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_mid_2",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.749209467987363,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 2.1509877524549617,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 2.870230257753116,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 3.959715740462135,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 4.723424348179199,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 5.487132955896264,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 6.51387769172044,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 7.540622427544617,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 8.438931525307185,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 9.337240623069754,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 10.23554972083232,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 11.1062342707931,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 11.976918820753877,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 12.847603370714651,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 13.718287920675431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 14.346619017764002,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 15.289098070478005,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 16.231577123192,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 17.174056175906,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 18.11653522862,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 19.059014281333997,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 19.84440616154614,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 20.62979804175828,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 21.46755817711066,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 22.30531831246304,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 23.143078447815423,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 24.085553102299706,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 25.02802775678399,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 25.656336862723983,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 26.284645968663988,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 26.755916282628988,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 27.541308162841133,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 27.85547371138542,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 28.405252425763635,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 28.95503114014185,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 29.81896440749006,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 30.68289767483827,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 31.54683094218648,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 32.4107642095347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 33.47166119909605,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 34.5325581886574,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 35.593455178218754,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 36.44040028329268,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 37.2873453883666,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 38.13429049344053,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 38.98123559851445,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 39.97674557297909,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 40.97225554744374,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 41.96776552190837,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 42.731224896608246,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 43.49468427130813,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 44.258143646008,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 45.23503444801237,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 45.60545335461183,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 45.60545335461183,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9860170659135704,
                                y: 0.9860170659135704,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_mid_3",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: -1.4272897706423164,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -1.0255114861747177,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: -0.3062689808765633,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.7832165018324553,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 1.5469251095495191,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 2.310633717266584,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 3.3373784530907606,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 4.364123188914938,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 5.262432286677505,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 6.160741384440073,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 7.0590504822026405,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 7.929735032163419,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 8.800419582124196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 9.671104132084974,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 10.541788682045752,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 11.170119779134325,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 12.112598831848326,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 13.05507788456232,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 13.997556937276322,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 14.94003598999032,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 15.88251504270432,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 16.667906922916462,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 17.453298803128604,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 18.291058938480983,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 19.128819073833363,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 19.966579209185745,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 20.909053863670028,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 21.85152851815431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 22.47983762409431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 23.10814673003431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 23.57941704399931,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 24.364808924211456,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 24.678974472755744,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 25.228753187133957,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 25.77853190151217,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 26.642465168860383,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 27.506398436208592,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 28.3703317035568,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 29.234264970905016,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 30.29516196046637,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 31.356058950027716,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 32.41695593958907,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 33.263901044663,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 34.11084614973692,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 34.95779125481085,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 35.80473635988477,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 36.80024633434941,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 37.795756308814056,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 38.79126628327869,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 39.554725657978565,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 40.31818503267844,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 41.08164440737832,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 42.05853520938268,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 42.42895411598215,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 42.42895411598215,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9860170659135704,
                                y: 0.9860170659135704,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_mid_4",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.749209467987363,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 2.1509877524549617,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 2.870230257753116,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 3.959715740462135,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 4.723424348179199,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 5.487132955896264,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 6.51387769172044,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 7.540622427544617,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 8.438931525307185,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 9.337240623069754,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 10.23554972083232,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 11.1062342707931,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 11.976918820753877,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 12.847603370714651,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 13.718287920675431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 14.346619017764002,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 15.289098070478005,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 16.231577123192,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 17.174056175906,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 18.11653522862,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 19.059014281333997,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 19.84440616154614,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 20.62979804175828,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 21.46755817711066,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 22.30531831246304,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 23.143078447815423,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 24.085553102299706,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 25.02802775678399,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 25.656336862723983,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 26.284645968663988,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 26.755916282628988,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 27.541308162841133,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 27.85547371138542,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 28.405252425763635,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 28.95503114014185,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 29.81896440749006,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 30.68289767483827,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 31.54683094218648,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 32.4107642095347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 33.47166119909605,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 34.5325581886574,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 35.593455178218754,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 36.44040028329268,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 37.2873453883666,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 38.13429049344053,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 38.98123559851445,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 39.97674557297909,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 40.97225554744374,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 41.96776552190837,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 42.731224896608246,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 43.49468427130813,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 44.258143646008,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 45.23503444801237,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 45.60545335461183,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 45.60545335461183,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9860170659135704,
                                y: 0.9860170659135704,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_mid_5",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: -1.4272897706423164,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -1.0255114861747177,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: -0.3062689808765633,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 0.7832165018324553,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 1.5469251095495191,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 2.310633717266584,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 3.3373784530907606,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 4.364123188914938,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 5.262432286677505,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 6.160741384440073,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 7.0590504822026405,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 7.929735032163419,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 8.800419582124196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 9.671104132084974,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 10.541788682045752,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 11.170119779134325,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 12.112598831848326,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 13.05507788456232,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 13.997556937276322,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 14.94003598999032,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 15.88251504270432,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 16.667906922916462,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 17.453298803128604,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 18.291058938480983,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 19.128819073833363,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 19.966579209185745,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 20.909053863670028,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 21.85152851815431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 22.47983762409431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 23.10814673003431,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 23.57941704399931,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 24.364808924211456,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 24.678974472755744,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 25.228753187133957,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 25.77853190151217,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 26.642465168860383,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 27.506398436208592,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 28.3703317035568,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 29.234264970905016,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 30.29516196046637,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 31.356058950027716,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 32.41695593958907,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 33.263901044663,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 34.11084614973692,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 34.95779125481085,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 35.80473635988477,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 36.80024633434941,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 37.795756308814056,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 38.79126628327869,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 39.554725657978565,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 40.31818503267844,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 41.08164440737832,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 42.05853520938268,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 42.42895411598215,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 42.42895411598215,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9860170659135704,
                                y: 0.9860170659135704,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_mid_6",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -2.663372438543347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: -2.53731917491071,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: -2.1355408904431115,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: -1.4162983851449569,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: -0.3268129024359383,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 0.43689570528112576,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 1.2006043129981907,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 2.2273490488223673,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 3.2540937846465448,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 4.1524028824091115,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 5.05071198017168,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 5.949021077934248,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 6.819705627895026,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 7.690390177855802,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 8.56107472781658,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 9.431759277777358,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 10.06009037486593,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 11.002569427579932,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 11.945048480293927,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 12.887527533007928,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 13.830006585721929,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 14.772485638435926,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 15.557877518648068,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 16.34326939886021,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 17.181029534212588,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 18.018789669564967,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 18.85654980491735,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 19.799024459401632,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 20.74149911388592,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 21.369808219825913,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 21.99811732576591,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 22.469387639730915,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 23.25477951994306,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 23.56894506848735,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 24.11872378286556,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 24.668502497243775,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 25.532435764591987,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 26.396369031940196,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 27.260302299288405,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 28.12423556663662,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 29.185132556197978,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 30.24602954575932,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 31.306926535320677,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 32.153871640394605,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 33.000816745468526,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 33.847761850542454,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 34.694706955616375,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 35.690216930081014,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 36.68572690454566,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 37.68123687901029,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 38.44469625371017,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 39.20815562841005,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 39.971615003109925,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 40.94850580511429,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 41.318924711713755,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 41.318924711713755,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9860170659135704,
                                y: 0.9860170659135704,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "wheel_big_r",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.14493598930828,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.2349740347601634,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 1.521958523665591,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 2.03570317030713,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 2.8139070865278577,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 3.3594132348971892,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 3.904919383266521,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 4.638308480283791,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 5.371697577301059,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 6.01334693284575,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 6.654996288390442,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 7.296645643935133,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 7.918563179621402,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 8.540480715307673,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 9.162398250993942,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 9.78431578668021,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 10.233123713172048,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 10.906323036539192,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 11.579522359906331,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 12.252721683273476,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 12.92592100664062,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 13.59912033000776,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 14.160114530159287,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 14.72110873031082,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 15.319508826991092,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 15.917908923671364,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 16.516309020351635,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 17.18950520212612,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 17.862701383900614,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 18.311493602429184,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 18.760285820957755,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 19.096907473789894,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 19.657901673941428,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 19.882305637187347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 20.275004718886073,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 20.667703800584796,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 21.28479899154781,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 21.901894182510812,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 22.518989373473826,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 23.136084564436832,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 23.893868128409228,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 24.651651692381616,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 25.409435256354016,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 26.014396045692532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 26.619356835031052,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 27.224317624369565,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 27.82927841370809,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 28.54035696689711,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 29.25143552008614,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 29.96251407327516,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 30.507842198060796,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 31.05317032284642,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 31.598498447632046,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 32.29627759192088,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 32.56086252520621,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 32.56086252520621,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.9829196301044176,
                                y: 0.9829196301044176,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "roller_l",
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
                            time_s: 0.25,
                            value: 0.23409891817489703,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 0.9802585893290088,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 2.31599467059701,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 4.339324852770901,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 5.757640838531164,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 7.175956824291426,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 9.082768476536328,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 10.989580128781226,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 12.657868453197423,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 14.326156777613622,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 15.99444510202982,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 17.61143069481412,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 19.22841628759842,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 20.84540188038272,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 22.462387473167023,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 23.629288082045797,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 25.379606322800367,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 27.129924563554937,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 28.880242804309507,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 30.630561045064084,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 32.380879285818644,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 33.839464206212625,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 35.29804912660661,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 36.853889377975314,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 38.409729629344014,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 39.96556988071273,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 41.71587995332639,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 43.466190025940065,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 44.63304979411435,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 45.79990956228863,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 46.675125859652205,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 48.13371078004618,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 48.717161084485575,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 49.73817869690226,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 50.75919630931894,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 52.36364380582277,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 53.96809130232659,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 55.5725387988304,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 57.17698629533423,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 59.14722356166246,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 61.11746082799067,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 63.08769809431892,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 64.66059614659906,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 66.2334941988792,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 67.80639225115934,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 69.3792903034395,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 71.22809454173095,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 73.07689878002243,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 74.92570301831391,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 76.34355614275654,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 77.76140926719917,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 79.1792623916418,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 80.99348816679276,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 81.68140899333463,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 81.68140899333463,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0169970170636171,
                                y: 1.0169970170636171,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "roller_c",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.5184364492350666,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.7525353674099635,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 2.498695038564075,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 3.834431119832076,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 5.857761302005968,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 7.27607728776623,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 8.694393273526492,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 10.601204925771391,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 12.508016578016292,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 14.17630490243249,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 15.844593226848689,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 17.512881551264886,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 19.12986714404919,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 20.74685273683349,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 22.36383832961779,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 23.98082392240209,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 25.147724531280865,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 26.898042772035435,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 28.648361012790005,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 30.398679253544575,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 32.14899749429915,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 33.89931573505371,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 35.35790065544769,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 36.816485575841675,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 38.37232582721038,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 39.92816607857908,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 41.48400632994779,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 43.23431640256146,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 44.98462647517513,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 46.15148624334942,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 47.3183460115237,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 48.19356230888727,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 49.65214722928125,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 50.23559753372064,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 51.25661514613733,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 52.277632758554006,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 53.88208025505784,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 55.48652775156166,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 57.09097524806547,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 58.6954227445693,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 60.665660010897525,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 62.635897277225745,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 64.60613454355398,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 66.17903259583413,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 67.75193064811427,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 69.3248287003944,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 70.89772675267457,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 72.74653099096602,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 74.5953352292575,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 76.44413946754898,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 77.86199259199161,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 79.27984571643424,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 80.69769884087687,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 82.51192461602783,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 83.1998454425697,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 83.1998454425697,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0169970170636171,
                                y: 1.0169970170636171,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "roller_r",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 0.9581857593448868,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 1.1922846775197835,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 1.9384443486738956,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 3.2741804299418966,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 5.297510612115788,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 6.715826597876051,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 8.134142583636311,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 10.040954235881212,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 11.947765888126114,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 13.61605421254231,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 15.284342536958508,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 16.952630861374708,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 18.569616454159007,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 20.186602046943307,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 21.803587639727606,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 23.42057323251191,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 24.587473841390683,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 26.337792082145253,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 28.088110322899823,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 29.838428563654393,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 31.58874680440897,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 33.33906504516353,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 34.79764996555751,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 36.25623488595149,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 37.8120751373202,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 39.3679153886889,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 40.923755640057614,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 42.67406571267128,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 44.42437578528495,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 45.591235553459235,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 46.75809532163352,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 47.63331161899709,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 49.091896539391065,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 49.67534684383046,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 50.696364456247146,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 51.717382068663824,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 53.321829565167654,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 54.92627706167148,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 56.53072455817529,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 58.13517205467912,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 60.10540932100734,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 62.07564658733556,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 64.04588385366381,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 65.61878190594395,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 67.19167995822409,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 68.76457801050422,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 70.33747606278439,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 72.18628030107584,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 74.03508453936732,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 75.8838887776588,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 77.30174190210143,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 78.71959502654406,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 80.13744815098669,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 81.95167392613764,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 82.63959475267951,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 82.63959475267951,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 1.0169970170636171,
                                y: 1.0169970170636171,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "axle_wheel_big_l",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -549.624,
                                y: 14.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: -549.624,
                                y: 14.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: -549.624,
                                y: 16.68,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: -549.624,
                                y: 18.42,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: -549.624,
                                y: 15.66,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: -549.624,
                                y: 15.36,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: -549.624,
                                y: 15.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: -549.624,
                                y: 16.14,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: -549.624,
                                y: 16.02,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: -549.624,
                                y: 14.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: -549.624,
                                y: 14.4,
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
                    node: "axle_wheel_mid_1",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -410.573,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: -410.573,
                                y: -115.16187156084015,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: -410.573,
                                y: -115.46269504488662,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: (
                                x: -410.573,
                                y: -114.98992921209047,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: -410.573,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: -410.573,
                                y: -109.82,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: -410.573,
                                y: -110.96,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: -410.573,
                                y: -111.86,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: -410.573,
                                y: -114.14,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: -410.573,
                                y: -114.62,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: -410.573,
                                y: -115.58,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: -410.573,
                                y: -110.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: -410.573,
                                y: -112.58,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: -410.573,
                                y: -115.82,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: -410.573,
                                y: -115.16,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: (
                                x: -410.573,
                                y: -114.8,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: -410.573,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: -410.573,
                                y: -113.72,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: -410.573,
                                y: -113.72,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: -410.573,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: -410.573,
                                y: -114.56,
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
                    node: "axle_wheel_mid_2",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -246.953,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: -246.953,
                                y: -114.92201598147992,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: -246.953,
                                y: -115.1029564277726,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: (
                                x: -246.953,
                                y: -114.81859544761438,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: -246.953,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: -246.953,
                                y: -114.08,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: -246.953,
                                y: -111.32,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: -246.953,
                                y: -113.66,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: -246.953,
                                y: -114.08,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: -246.953,
                                y: -114.8,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: -246.953,
                                y: -115.82,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: -246.953,
                                y: -111.86,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: -246.953,
                                y: -113.3,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: -246.953,
                                y: -115.22,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: -246.953,
                                y: -114.92,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: -246.953,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: -246.953,
                                y: -114.08,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: -246.953,
                                y: -114.08,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: -246.953,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: -246.953,
                                y: -114.56,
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
                    node: "axle_wheel_mid_3",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -82.727,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: -82.727,
                                y: -114.68127204812208,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: -82.727,
                                y: -114.74188544541003,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: (
                                x: -82.727,
                                y: -114.64662711364024,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: -82.727,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: -82.727,
                                y: -115.76,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: -82.727,
                                y: -113.18,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: -82.727,
                                y: -113.18,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: -82.727,
                                y: -113.48,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: -82.727,
                                y: -114.5,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: -82.727,
                                y: -115.22,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: -82.727,
                                y: -113.6,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: -82.727,
                                y: -113.84,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: -82.727,
                                y: -114.44,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: -82.727,
                                y: -114.68,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: -82.727,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: -82.727,
                                y: -114.38,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: -82.727,
                                y: -114.38,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: -82.727,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: -82.727,
                                y: -114.56,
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
                    node: "axle_wheel_mid_4",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 80.893,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: 80.893,
                                y: -114.44141646876184,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: 80.893,
                                y: -114.38214682829604,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: (
                                x: 80.893,
                                y: -114.47529334916412,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 80.893,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: 80.893,
                                y: -115.52,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: 80.893,
                                y: -115.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: 80.893,
                                y: -113.06,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: 80.893,
                                y: -112.52,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: 80.893,
                                y: -114.02,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: 80.893,
                                y: -113.9,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: 80.893,
                                y: -114.02,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: 80.893,
                                y: -114.32,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 80.893,
                                y: -113.66,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: 80.893,
                                y: -114.44,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: 80.893,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: 80.893,
                                y: -114.74,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: 80.893,
                                y: -114.74,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: 80.893,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 80.893,
                                y: -114.56,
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
                    node: "axle_wheel_mid_5",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 244.513,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: 244.513,
                                y: -114.20156088940162,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: 244.513,
                                y: -114.02240821118204,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: (
                                x: 244.513,
                                y: -114.30395958468804,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 244.513,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: 244.513,
                                y: -115.28,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: 244.513,
                                y: -114.02,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: 244.513,
                                y: -113.12,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: 244.513,
                                y: -112.34,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: 244.513,
                                y: -111.74,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: 244.513,
                                y: -112.58,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: 244.513,
                                y: -114.26,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: 244.513,
                                y: -114.62,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 244.513,
                                y: -113.18,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: 244.513,
                                y: -114.26,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: (
                                x: 244.513,
                                y: -114.38,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: 244.513,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: 244.513,
                                y: -115.04,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: 244.513,
                                y: -115.04,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: 244.513,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 244.513,
                                y: -114.56,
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
                    node: "axle_wheel_mid_6",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 408.739,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: (
                                x: 408.739,
                                y: -113.96081695604376,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: (
                                x: 408.739,
                                y: -113.66133722881946,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: (
                                x: 408.739,
                                y: -114.13199125071388,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 408.739,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: 408.739,
                                y: -114.74,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: 408.739,
                                y: -113.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: 408.739,
                                y: -112.64,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: 408.739,
                                y: -114.68,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: 408.739,
                                y: -113.3,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: 408.739,
                                y: -112.22,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: 408.739,
                                y: -112.82,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: 408.739,
                                y: -113.84,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 408.739,
                                y: -112.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: 408.739,
                                y: -114.08,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: 408.739,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: 408.739,
                                y: -115.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: 408.739,
                                y: -115.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: 408.739,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 408.739,
                                y: -114.56,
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
                    node: "axle_wheel_big_r",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 547.337,
                                y: 14.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: 547.337,
                                y: 14.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 547.337,
                                y: 15.18,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: 547.337,
                                y: 15.18,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: 547.337,
                                y: 14.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 547.337,
                                y: 14.4,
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
                    node: "axle_roller_l",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -337.39,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: -337.39,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.1666666666666665,
                            value: (
                                x: -337.39,
                                y: 110.271,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: -337.39,
                                y: 110.871,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: -337.39,
                                y: 111.111,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.6666666666666665,
                            value: (
                                x: -337.39,
                                y: 109.671,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: -337.39,
                                y: 109.611,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: -337.39,
                                y: 110.331,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: -337.39,
                                y: 110.571,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: -337.39,
                                y: 109.851,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: -337.39,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: -337.39,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: -337.39,
                                y: 109.251,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: -337.39,
                                y: 109.251,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: -337.39,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: -337.39,
                                y: 109.431,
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
                    node: "axle_roller_c",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.089,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 0.089,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: 0.089,
                                y: 109.731,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: 0.089,
                                y: 109.851,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: 0.089,
                                y: 110.091,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3333333333333335,
                            value: (
                                x: 0.089,
                                y: 109.551,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 0.089,
                                y: 109.131,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: 0.089,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333333333333,
                            value: (
                                x: 0.089,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333333333333,
                            value: (
                                x: 0.089,
                                y: 109.131,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.166666666666667,
                            value: (
                                x: 0.089,
                                y: 109.131,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.5,
                            value: (
                                x: 0.089,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 0.089,
                                y: 109.431,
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
                    node: "axle_roller_r",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 334.686,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: (
                                x: 334.686,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.3333333333333335,
                            value: (
                                x: 334.686,
                                y: 108.951,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: (
                                x: 334.686,
                                y: 108.771,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.8333333333333335,
                            value: (
                                x: 334.686,
                                y: 108.531,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: (
                                x: 334.686,
                                y: 109.071,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.1666666666666665,
                            value: (
                                x: 334.686,
                                y: 110.031,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: (
                                x: 334.686,
                                y: 109.671,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.6666666666666665,
                            value: (
                                x: 334.686,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: (
                                x: 334.686,
                                y: 109.431,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [],
                    scale: [],
                ),
            ],
            attachment_tracks: [],
            draw_order_tracks: [],
            path_tracks: [
                (
                    constraint: "treads_path",
                    start: [
                        (
                            time_s: 0.0,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.25,
                            value: 8.451765502599999,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5,
                            value: 35.390662176099994,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.75,
                            value: 83.6152683394,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0,
                            value: 156.6643553125,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.125,
                            value: 207.8703763129,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.25,
                            value: 259.0763973133,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.375,
                            value: 327.91876987975,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.5,
                            value: 396.7611424462,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.583333,
                            value: 456.9920133046333,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.666667,
                            value: 517.2228841630666,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.75,
                            value: 577.4537550214999,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.8125,
                            value: 635.832423141125,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.875,
                            value: 694.21109126075,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.9375,
                            value: 752.589759380375,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.0,
                            value: 810.9684275000001,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.066667,
                            value: 853.0975000645999,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.12,
                            value: 916.28992932106,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.173333,
                            value: 979.48235857752,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.226667,
                            value: 1042.67478783398,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.28,
                            value: 1105.86721709044,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.333333,
                            value: 1169.0596463469,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.416666,
                            value: 1221.7195125646,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.5,
                            value: 1274.3793787823,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.555556,
                            value: 1330.5504925430666,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.611111,
                            value: 1386.7216063038331,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.666667,
                            value: 1442.8927200646,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.75,
                            value: 1506.0848544234498,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.833333,
                            value: 1569.2769887823,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 2.916666,
                            value: 1611.4045868588498,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.0,
                            value: 1653.5321849354,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.066667,
                            value: 1685.1304638468998,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.133333,
                            value: 1737.7903300646,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.166667,
                            value: 1758.8548663468998,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.2,
                            value: 1795.7170675969,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.233333,
                            value: 1832.5792688469,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.3,
                            value: 1890.505269135175,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.366667,
                            value: 1948.4312694234495,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.433333,
                            value: 2006.3572697117247,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.5,
                            value: 2064.28327,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.583333,
                            value: 2135.4155225081,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.666667,
                            value: 2206.5477750162,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.75,
                            value: 2277.6800275243,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.8125,
                            value: 2334.46698579395,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.875,
                            value: 2391.2539440635996,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 3.9375,
                            value: 2448.0409023332495,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.0,
                            value: 2504.8278606029,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.083333,
                            value: 2571.575968642333,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.166667,
                            value: 2638.3240766817667,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.25,
                            value: 2705.0721847212,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.333333,
                            value: 2756.261494857033,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.416667,
                            value: 2807.4508049928663,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.5,
                            value: 2858.6401151287,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.666667,
                            value: 2924.1398232857996,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 4.833333,
                            value: 2948.9761,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 5.7,
                            value: 2948.9761,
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
            id: "shoot",
            name: "Shoot",
            duration_s: 1.067,
            looping: false,
            mask: None,
            transform_tracks: [
                (
                    node: "tracks",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 195.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 0.0,
                                y: 195.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 46.59,
                                y: 195.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 33.37,
                                y: 195.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 13.22,
                                y: 195.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 0.0,
                                y: 195.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 195.136,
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
                        (
                            time_s: 0.06666666666666667,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: -0.017453292519943295,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: -0.054105206811824215,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: -0.0296705972839036,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: -0.019198621771937627,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: -0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: -0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "hull",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 0.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 0.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 78.2,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 54.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 23.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: -3.8999999999999986,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: -6.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: (
                                x: 0.0,
                                y: 205.136,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 205.136,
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
                        (
                            time_s: 0.06666666666666667,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: -0.04363323129985824,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: -0.1291543646475804,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: -0.09773843811168244,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: -0.0471238898038469,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: 0.0017453292519943311,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 0.026179938779914945,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5333333333333333,
                            value: -0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: -0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "cannon_mount",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -235.046,
                                y: 96.073,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: -235.046,
                                y: 96.073,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: -200.276,
                                y: 96.97702,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: -211.046,
                                y: 96.697,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: -223.046,
                                y: 96.385,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: -233.746,
                                y: 96.1068,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: (
                                x: -233.746,
                                y: 96.1068,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5333333333333333,
                            value: (
                                x: -234.046,
                                y: 96.099,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: -234.046,
                                y: 96.099,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: -235.046,
                                y: 96.073,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: 3.1904618726456344,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 3.2532937257174304,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: 3.204424506661589,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 3.1328660073298216,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: 3.0787608005179976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 3.0543261909900767,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: 3.0892327760299634,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5333333333333333,
                            value: 3.113667385557884,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: 3.12413936106985,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: 3.1381019950858047,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: 3.1485739705977704,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "mg",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 1.4381513036433275,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: 1.319468914507713,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 1.2514010736799344,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: 1.254891732183923,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 1.2479104151759457,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: 1.2566370614359172,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5333333333333333,
                            value: 1.2985249634837812,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: 1.3508848410436112,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: 1.4905111812031575,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: 1.7174039839624204,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 1.710422666954443,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "antenna",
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
                            time_s: 0.06666666666666667,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: 0.14835298641951802,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 0.460766922526503,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: 0.3769911184307752,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 0.23911010752322315,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: -0.1239183768915974,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: -0.2007128639793479,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: 0.4188790204786391,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.5333333333333333,
                            value: -0.13264502315156904,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: 0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: -0.010471975511965976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: -0.010471975511965976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "axle_wheel_mid_1",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -410.573,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: -410.573,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: -408.5736523185448,
                                y: -121.7254868681748,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: -404.3777311844641,
                                y: -136.76330048359816,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: -407.1744350776097,
                                y: -126.74015883275618,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: -408.3737409986915,
                                y: -122.4419515183678,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: -409.7732268202655,
                                y: -117.42631698431497,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: -409.7732268202655,
                                y: -117.42631698431497,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: -410.573,
                                y: -114.56,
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
                    node: "axle_wheel_mid_2",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -246.953,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: -246.953,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: -244.9536523185448,
                                y: -118.86992412690648,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: -240.75773118446415,
                                y: -127.91492510302922,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: -243.55443507760972,
                                y: -121.88616797555036,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: -244.7537409986915,
                                y: -119.30086599293055,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: -246.15322682026553,
                                y: -116.2840431743625,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: -246.15322682026553,
                                y: -116.2840431743625,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: -246.953,
                                y: -114.56,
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
                    node: "axle_wheel_mid_3",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: -82.727,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: -82.727,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: -76.53173118446415,
                                y: -119.03377796179151,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: -79.32843507760971,
                                y: -117.01419937442896,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: -80.52774099869156,
                                y: -116.14814681739912,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: -81.92722682026553,
                                y: -115.13753872066948,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: -81.92722682026553,
                                y: -115.13753872066948,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: -82.727,
                                y: -114.56,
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
                    node: "axle_wheel_mid_4",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 80.893,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 80.893,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 87.08826881553586,
                                y: -110.18540258122258,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 84.2915649223903,
                                y: -112.16020851722314,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 83.09225900130845,
                                y: -113.0070612919619,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: 81.69277317973447,
                                y: -113.995264910717,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: 81.69277317973447,
                                y: -113.995264910717,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 80.893,
                                y: -114.56,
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
                    node: "axle_wheel_mid_5",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 244.513,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 244.513,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 246.5123476814552,
                                y: -110.2926597448005,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 250.70826881553583,
                                y: -101.33702720065364,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 247.91156492239028,
                                y: -107.30621766001732,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 246.71225900130847,
                                y: -109.86597576652468,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: 245.31277317973448,
                                y: -112.85299110076453,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: 245.31277317973448,
                                y: -112.85299110076453,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 244.513,
                                y: -114.56,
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
                    node: "axle_wheel_mid_6",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 408.739,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 408.739,
                                y: -114.56,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 410.7383476814552,
                                y: -107.42652084523118,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 414.93426881553586,
                                y: -92.45588005941592,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 412.13756492239025,
                                y: -102.43424905889592,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 410.9382590013085,
                                y: -106.71325659099324,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: 409.5387731797345,
                                y: -111.7064866470715,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: (
                                x: 409.5387731797345,
                                y: -111.7064866470715,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 408.739,
                                y: -114.56,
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
                    node: "wheel_mid_1",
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
                            time_s: 0.06666666666666667,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: 0.017453292519943295,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 0.054105206811824215,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 0.0296705972839036,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: 0.019198621771937627,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: 0.006981317007977318,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 0.0,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "wheel_mid_2",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: 1.6406094968746698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 1.6772614111665507,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 1.65282680163863,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: 1.642354826126664,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 1.6301375213627038,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: 1.6301375213627038,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "wheel_mid_3",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: -1.53588974175501,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: -1.4992378274631293,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: -1.5236724369910497,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: -1.5341444125030157,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: -1.546361717266976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: -1.546361717266976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "wheel_mid_4",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: 1.6406094968746698,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 1.6772614111665507,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 1.65282680163863,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: 1.642354826126664,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 1.6301375213627038,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: 1.6301375213627038,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 1.6231562043547263,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "wheel_mid_5",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: -1.53588974175501,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: -1.4992378274631293,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: -1.5236724369910497,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: -1.5341444125030157,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: -1.546361717266976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: -1.546361717266976,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: -1.5533430342749532,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "wheel_mid_6",
                    translation: [],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: -2.663372438543347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: -2.663372438543347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: -2.6459191460234033,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: -2.609267231731523,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: -2.6337018412594433,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: -2.644173816771409,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: -2.6563911215353695,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.9333333333333332,
                            value: -2.6563911215353695,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: -2.663372438543347,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [],
                ),
                (
                    node: "muzzle",
                    translation: [],
                    rotation: [],
                    scale: [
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
                        (
                            time_s: 0.06333333333333332,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 1.1,
                                y: 1.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 2.1,
                                y: 2.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 6.0,
                                y: 6.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 5.0,
                                y: 5.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 2.8,
                                y: 2.8,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "puff_1",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 1021.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 1536.6799999999998,
                                y: -12.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 2026.68,
                                y: -80.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: (
                                x: 2296.68,
                                y: -140.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            value: (
                                x: 2576.68,
                                y: -260.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: (
                                x: 2646.68,
                                y: -360.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 2646.68,
                                y: -360.0,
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
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 1.2096000000000002,
                                y: 1.2096000000000002,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 6.588,
                                y: 6.588,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 5.4,
                                y: 5.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: (
                                x: 3.672,
                                y: 3.672,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            value: (
                                x: 1.62,
                                y: 1.62,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "puff_2",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 1021.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 1536.6799999999998,
                                y: -12.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 2026.68,
                                y: -80.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: (
                                x: 2296.68,
                                y: -140.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            value: (
                                x: 2576.68,
                                y: -260.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: (
                                x: 2646.68,
                                y: -360.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 2646.68,
                                y: -360.0,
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
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.06666666666666667,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 1.12,
                                y: 1.12,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 6.1,
                                y: 6.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.26666666666666666,
                            value: (
                                x: 5.0,
                                y: 5.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4,
                            value: (
                                x: 3.4,
                                y: 3.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            value: (
                                x: 1.5,
                                y: 1.5,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "puff_3",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 1010.43,
                                y: -27.75,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 1448.1799999999998,
                                y: -230.3,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3,
                            value: (
                                x: 1864.68,
                                y: -479.6,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.43333333333333335,
                            value: (
                                x: 2094.18,
                                y: -639.5,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6333333333333333,
                            value: (
                                x: 2332.18,
                                y: -863.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8333333333333334,
                            value: (
                                x: 2391.68,
                                y: -989.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 2391.68,
                                y: -989.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: 3.204424506661589,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3,
                            value: 3.5604716740684323,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.43333333333333335,
                            value: 3.874630939427412,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6333333333333333,
                            value: 4.50294947014537,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8333333333333334,
                            value: 5.026548245743669,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 5.026548245743669,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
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
                        (
                            time_s: 0.1,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 0.8400000000000001,
                                y: 0.8400000000000001,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 4.574999999999999,
                                y: 4.574999999999999,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3,
                            value: (
                                x: 3.75,
                                y: 3.75,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.43333333333333335,
                            value: (
                                x: 2.55,
                                y: 2.55,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6333333333333333,
                            value: (
                                x: 1.125,
                                y: 1.125,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8333333333333334,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "puff_4",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.1,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 1030.68,
                                y: 24.975,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 1607.48,
                                y: 184.47000000000003,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3,
                            value: (
                                x: 2156.28,
                                y: 279.64000000000004,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.43333333333333335,
                            value: (
                                x: 2458.6800000000003,
                                y: 309.55,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6333333333333333,
                            value: (
                                x: 2772.28,
                                y: 282.7900000000001,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8333333333333334,
                            value: (
                                x: 2850.6800000000003,
                                y: 206.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 2850.6800000000003,
                                y: 206.1,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: 3.085043985825177,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3,
                            value: 2.7646015351590183,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.43333333333333335,
                            value: 2.4818581963359363,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6333333333333333,
                            value: 1.9163715186897736,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8333333333333334,
                            value: 1.4451326206513049,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 1.4451326206513049,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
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
                        (
                            time_s: 0.1,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 0.8960000000000001,
                                y: 0.8960000000000001,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.2,
                            value: (
                                x: 4.88,
                                y: 4.88,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3,
                            value: (
                                x: 4.0,
                                y: 4.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.43333333333333335,
                            value: (
                                x: 2.72,
                                y: 2.72,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6333333333333333,
                            value: (
                                x: 1.2000000000000002,
                                y: 1.2000000000000002,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8333333333333334,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    node: "puff_5",
                    translation: [
                        (
                            time_s: 0.0,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 946.68,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 1066.6799999999998,
                                y: -16.65,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 1890.68,
                                y: -142.98,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: 2674.68,
                                y: -319.76,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4666666666666667,
                            value: (
                                x: 3106.68,
                                y: -439.7,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: (
                                x: 3554.68,
                                y: -621.86,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8666666666666667,
                            value: (
                                x: 3666.68,
                                y: -737.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 3666.68,
                                y: -737.4,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    rotation: [
                        (
                            time_s: 0.0,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: 3.141592653589793,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: 3.1792917654328705,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: 3.392920065876977,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4666666666666667,
                            value: 3.581415625092364,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: 3.958406743523139,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8666666666666667,
                            value: 4.272566008882119,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: 4.272566008882119,
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                    scale: [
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
                        (
                            time_s: 0.13333333333333333,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.16666666666666666,
                            value: (
                                x: 0.784,
                                y: 0.784,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.23333333333333336,
                            value: (
                                x: 4.27,
                                y: 4.27,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.3333333333333333,
                            value: (
                                x: 3.5,
                                y: 3.5,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.4666666666666667,
                            value: (
                                x: 2.38,
                                y: 2.38,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6666666666666666,
                            value: (
                                x: 1.0499999999999998,
                                y: 1.0499999999999998,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.8666666666666667,
                            value: (
                                x: 0.0,
                                y: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0666666666666669,
                            value: (
                                x: 0.0,
                                y: 0.0,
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
            color_tracks: [
                (
                    slot: "slot.puff_1",
                    keys: [
                        (
                            time_s: 0.0666667,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0333334,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_2",
                    keys: [
                        (
                            time_s: 0.0666667,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0333334,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_3",
                    keys: [
                        (
                            time_s: 0.0666667,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0333334,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_4",
                    keys: [
                        (
                            time_s: 0.0666667,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0333334,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 0.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                    ],
                ),
                (
                    slot: "slot.puff_5",
                    keys: [
                        (
                            time_s: 0.0666667,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 0.6,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            ),
                            interpolation: (
                                mode: "linear",
                            ),
                        ),
                        (
                            time_s: 1.0333334,
                            color: (
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 0.0,
                            ),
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
        "cannon-connector": "parts/cannon-connector.png",
        "smoke-glow": "parts/smoke-glow.png",
        "smoke-puff01-bg": "parts/smoke-puff01-bg.png",
        "smoke-puff01-fg": "parts/smoke-puff01-fg.png",
        "smoke-puff02-fg": "parts/smoke-puff02-fg.png",
        "smoke-puff03-fg": "parts/smoke-puff03-fg.png",
        "smoke-puff04-fg": "parts/smoke-puff04-fg.png",
        "tank-antenna": "parts/antenna.png",
        "tank-bottom": "parts/tank-bottom.png",
        "tank-cannon": "parts/cannon.png",
        "tank-guntower": "parts/guntower.png",
        "tank-mg": "parts/machinegun.png",
        "tank-mg-mount": "parts/machinegun-mount.png",
        "tank-shadow": "parts/tank-bottom-shadow.png",
        "tank-top": "parts/tank-top.png",
        "tread": "parts/tread.png",
        "tread-inside": "parts/tread-inside.png",
        "wheel-big": "parts/wheel-big.png",
        "wheel-big-overlay": "parts/wheel-big-overlay.png",
        "wheel-mid": "parts/wheel-mid.png",
        "wheel-mid-overlay": "parts/wheel-mid-overlay.png",
        "wheel-small": "parts/wheel-small.png",
    },
)`;export{n as default};
