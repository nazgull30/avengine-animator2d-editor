use std::collections::{BTreeMap, HashSet};

use avengine_animator_runtime::{
    EventBatch, MAX_PLAYBACK_EVENTS, PlaybackError, advance_events, start_events,
};
use avengine_animator_schema::{AnimDocument, EventKey};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints validate");
    doc
}

fn event(time_s: f64, id: &str, payload: &[(&str, &str)]) -> EventKey {
    EventKey {
        time_s,
        id: id.into(),
        payload: payload
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect::<BTreeMap<_, _>>(),
    }
}

fn doc_with_events(events: Vec<EventKey>, looping: bool) -> AnimDocument {
    doc_with_duration(events, looping, 1.0)
}

fn doc_with_duration(events: Vec<EventKey>, looping: bool, duration_s: f64) -> AnimDocument {
    let mut doc = fixture();
    doc.clips[0].duration_s = duration_s;
    doc.clips[0].looping = looping;
    doc.clips[0].events = events;
    doc.validate().expect("custom events validate");
    doc
}

fn ids(batch: &EventBatch) -> Vec<&str> {
    batch.events.iter().map(|event| event.id.as_str()).collect()
}

fn times(batch: &EventBatch) -> Vec<f64> {
    batch
        .events
        .iter()
        .map(|event| event.occurrence_s)
        .collect()
}

#[test]
fn start_emits_zero_time_events_once_in_stable_array_order() {
    let doc = doc_with_events(
        vec![
            event(0.5, "half_b", &[]),
            event(0.5, "half_c", &[]),
            event(0.25, "quarter", &[]),
            event(0.0, "zero_second", &[("surface", "grass")]),
            event(0.0, "zero_first", &[("surface", "stone")]),
        ],
        true,
    );
    let batch = start_events(&doc, &"idle".into()).unwrap();
    assert_eq!(batch.clip.as_str(), "idle");
    assert!(batch.looping);
    assert_eq!(batch.from_s, 0.0);
    assert_eq!(batch.to_s, 0.0);
    // Source indices are 3 and 4; ties follow clip array order, not event id.
    assert_eq!(ids(&batch), vec!["zero_second", "zero_first"]);
    assert_eq!(
        batch
            .events
            .iter()
            .map(|event| event.event_index)
            .collect::<Vec<_>>(),
        vec![3, 4]
    );
    assert_eq!(batch.events[0].occurrence_s, 0.0);
    assert_eq!(batch.events[0].clip_time_s, 0.0);
    assert_eq!(
        batch.events[0].payload.get("surface").map(String::as_str),
        Some("grass")
    );
    assert_eq!(
        batch.events[1].payload.get("surface").map(String::as_str),
        Some("stone")
    );
}

#[test]
fn advance_sorts_unsorted_and_tied_events_by_time_then_source_index() {
    let doc = doc_with_events(
        vec![
            event(0.5, "half_b", &[]),
            event(0.5, "half_c", &[]),
            event(0.25, "quarter", &[]),
            event(0.0, "zero_second", &[]),
            event(0.0, "zero_first", &[]),
        ],
        true,
    );
    let batch = advance_events(&doc, &"idle".into(), 0.0, 0.6).unwrap();
    assert_eq!(ids(&batch), vec!["quarter", "half_b", "half_c"]);
    assert_eq!(times(&batch), vec![0.25, 0.5, 0.5]);
    assert_eq!(
        batch
            .events
            .iter()
            .map(|event| event.event_index)
            .collect::<Vec<_>>(),
        vec![2, 0, 1]
    );
    assert_eq!(
        batch
            .events
            .iter()
            .map(|event| event.clip_time_s)
            .collect::<Vec<_>>(),
        vec![0.25, 0.5, 0.5]
    );
}

#[test]
fn repeated_advances_match_one_multi_wrap_advance_without_duplicates() {
    let doc = doc_with_events(
        vec![
            event(0.0, "wrap_zero", &[("k", "0")]),
            event(0.25, "tie_a", &[]),
            event(0.25, "tie_b", &[]),
            event(0.75, "late", &[]),
        ],
        true,
    );
    let clip = "idle".into();

    let start = start_events(&doc, &clip).unwrap();
    assert_eq!(ids(&start), vec!["wrap_zero"]);
    assert_eq!(times(&start), vec![0.0]);

    let single = advance_events(&doc, &clip, 0.0, 3.5).unwrap();
    let expected: Vec<f64> = vec![
        0.25, 0.25, 0.75, 1.0, 1.25, 1.25, 1.75, 2.0, 2.25, 2.25, 2.75, 3.0, 3.25, 3.25,
    ];
    assert_eq!(times(&single), expected);
    assert_eq!(
        ids(&single),
        vec![
            "tie_a",
            "tie_b",
            "late",
            "wrap_zero",
            "tie_a",
            "tie_b",
            "late",
            "wrap_zero",
            "tie_a",
            "tie_b",
            "late",
            "wrap_zero",
            "tie_a",
            "tie_b",
        ]
    );

    let boundaries = [0.0, 0.7, 1.0, 1.25, 2.3, 3.0, 3.5];
    let mut repeated = Vec::new();
    for pair in boundaries.windows(2) {
        let batch = advance_events(&doc, &clip, pair[0], pair[1]).unwrap();
        repeated.extend(batch.events);
    }
    assert_eq!(repeated, single.events);

    // No event source index repeats at the same absolute occurrence time.
    let mut seen = HashSet::new();
    for item in &single.events {
        assert!(
            seen.insert((item.event_index, item.occurrence_s.to_bits())),
            "duplicate event {} at {}",
            item.event_index,
            item.occurrence_s
        );
    }

    // Calling the same advance twice duplicates only across calls, not within
    // a batch; each call still emits each occurrence at most once.
    let again = advance_events(&doc, &clip, 1.0, 2.0).unwrap();
    assert_eq!(times(&again), vec![1.25, 1.25, 1.75, 2.0]);
}

#[test]
fn exact_zero_wrap_and_duration_endpoints() {
    // Looping duration 2.0: zero-time event occurs at 0 (start), then 2, 4.
    let looping = doc_with_duration(
        vec![event(0.0, "zero", &[]), event(1.5, "mid", &[])],
        true,
        2.0,
    );
    let clip = "idle".into();
    let start = start_events(&looping, &clip).unwrap();
    assert_eq!(times(&start), vec![0.0]);
    assert_eq!(ids(&start), vec!["zero"]);

    // Inclusive end: occurrence 2.0 is included, event at 1.5 precedes it.
    let first = advance_events(&looping, &clip, 0.0, 2.0).unwrap();
    assert_eq!(times(&first), vec![1.5, 2.0]);
    assert_eq!(ids(&first), vec!["mid", "zero"]);

    // Exact boundary rules: 1.5 is excluded from the start, 2.0 included.
    let tail = advance_events(&looping, &clip, 1.5, 2.0).unwrap();
    assert_eq!(times(&tail), vec![2.0]);
    assert_eq!(ids(&tail), vec!["zero"]);

    // Occurrence at 2.0 is excluded when from == 2.0; next wrap at 4.0.
    let next = advance_events(&looping, &clip, 2.0, 4.0).unwrap();
    assert_eq!(times(&next), vec![3.5, 4.0]);
    assert_eq!(ids(&next), vec!["mid", "zero"]);

    // A sub-period advance ending exactly at duration includes zero at wrap.
    let narrow = advance_events(&looping, &clip, 1.9, 2.0).unwrap();
    assert_eq!(times(&narrow), vec![2.0]);

    // Non-looping duration endpoint: event at duration is emitted exactly once
    // at t == duration, and zero-time events only at start.
    let non_loop = doc_with_events(
        vec![
            event(0.0, "start_zero", &[]),
            event(1.0, "at_end", &[]),
            event(0.5, "mid", &[]),
        ],
        false,
    );
    let start = start_events(&non_loop, &clip).unwrap();
    assert_eq!(ids(&start), vec!["start_zero"]);
    let to_end = advance_events(&non_loop, &clip, 0.0, 1.0).unwrap();
    assert_eq!(times(&to_end), vec![0.5, 1.0]);
    assert_eq!(ids(&to_end), vec!["mid", "at_end"]);
    let from_end = advance_events(&non_loop, &clip, 1.0, 5.0).unwrap();
    assert!(from_end.events.is_empty());
    assert_eq!(from_end.from_s, 1.0);
    assert_eq!(from_end.to_s, 1.0);
}

#[test]
fn non_looping_advance_clamps_and_never_repeats_events() {
    let doc = doc_with_events(
        vec![
            event(0.0, "zero", &[]),
            event(0.25, "a", &[]),
            event(0.75, "b", &[]),
            event(1.0, "end", &[]),
        ],
        false,
    );
    let clip = "idle".into();
    let beyond = advance_events(&doc, &clip, 0.0, 9.0).unwrap();
    assert!(!beyond.looping);
    assert_eq!(beyond.from_s, 0.0);
    assert_eq!(beyond.to_s, 1.0);
    assert_eq!(ids(&beyond), vec!["a", "b", "end"]);
    assert_eq!(times(&beyond), vec![0.25, 0.75, 1.0]);

    let after = advance_events(&doc, &clip, 9.0, 12.0).unwrap();
    assert_eq!(after.from_s, 1.0);
    assert_eq!(after.to_s, 1.0);
    assert!(after.events.is_empty());

    let repeated = advance_events(&doc, &clip, 0.0, 0.5)
        .unwrap()
        .events
        .into_iter()
        .chain(advance_events(&doc, &clip, 0.5, 1.5).unwrap().events)
        .chain(advance_events(&doc, &clip, 1.5, 9.0).unwrap().events)
        .collect::<Vec<_>>();
    assert_eq!(repeated, beyond.events);
}

#[test]
fn events_are_not_masked_by_clip_or_layer_masks() {
    let mut doc = fixture();
    doc.clips[0].events = vec![event(0.0, "zero", &[]), event(0.25, "quiet", &[])];
    doc.layers[0].visible = false;
    doc.validate().unwrap();
    assert!(doc.clips[0].mask.is_some());
    let clip = "idle".into();
    let start = start_events(&doc, &clip).unwrap();
    assert_eq!(ids(&start), vec!["zero"]);
    let advance = advance_events(&doc, &clip, 0.0, 0.5).unwrap();
    assert_eq!(ids(&advance), vec!["quiet"]);
}

#[test]
fn invalid_times_unknown_clips_and_invalid_event_keys_are_errors() {
    let valid = doc_with_events(vec![event(0.25, "a", &[])], true);
    let clip = "idle".into();

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(
            advance_events(&valid, &clip, bad, 1.0).unwrap_err(),
            PlaybackError::NonFiniteTime
        );
        assert_eq!(
            advance_events(&valid, &clip, 0.0, bad).unwrap_err(),
            PlaybackError::NonFiniteTime
        );
    }
    for (from_s, to_s) in [
        (-1.0, 0.5),
        (0.0, -0.5),
        (0.5, 0.5),
        (0.75, 0.5),
        (0.0, 0.0),
    ] {
        assert_eq!(
            advance_events(&valid, &clip, from_s, to_s).unwrap_err(),
            PlaybackError::InvalidTimeRange { from_s, to_s }
        );
    }
    assert_eq!(
        start_events(&valid, &"missing".into()).unwrap_err(),
        PlaybackError::UnknownClip {
            clip: "missing".into()
        }
    );
    assert_eq!(
        advance_events(&valid, &"missing".into(), 0.0, 1.0).unwrap_err(),
        PlaybackError::UnknownClip {
            clip: "missing".into()
        }
    );

    // Defensive validation of malformed event keys in a directly constructed
    // document, even though validated documents cannot contain them.
    let mut negative = valid.clone();
    negative.clips[0].events = vec![event(-0.1, "bad", &[])];
    assert_eq!(
        start_events(&negative, &clip).unwrap_err(),
        PlaybackError::InvalidEventTime {
            clip: clip.clone(),
            event_index: 0
        }
    );
    let mut past_end = valid.clone();
    past_end.clips[0].events = vec![event(1.5, "bad", &[])];
    assert_eq!(
        advance_events(&past_end, &clip, 0.0, 1.0).unwrap_err(),
        PlaybackError::InvalidEventTime {
            clip: clip.clone(),
            event_index: 0
        }
    );
    let mut nan = valid.clone();
    nan.clips[0].events = vec![event(f64::NAN, "bad", &[])];
    assert_eq!(
        start_events(&nan, &clip).unwrap_err(),
        PlaybackError::InvalidEventTime {
            clip: clip.clone(),
            event_index: 0
        }
    );
    // Non-looping clips may have an event exactly at duration, but looping
    // clips may not.
    let at_end_valid = doc_with_events(vec![event(1.0, "end", &[])], false);
    assert_eq!(
        advance_events(&at_end_valid, &clip, 0.0, 1.0)
            .unwrap()
            .events
            .len(),
        1
    );
    let mut looping_at_end = valid.clone();
    looping_at_end.clips[0].events = vec![event(1.0, "end", &[])];
    assert_eq!(
        advance_events(&looping_at_end, &clip, 0.0, 1.0).unwrap_err(),
        PlaybackError::InvalidEventTime {
            clip,
            event_index: 0
        }
    );

    let mut bad_duration = valid;
    bad_duration.clips[0].duration_s = 0.0;
    assert_eq!(
        start_events(&bad_duration, &"idle".into()).unwrap_err(),
        PlaybackError::InvalidClipDuration {
            clip: "idle".into()
        }
    );
}

#[test]
fn excessive_advances_error_without_truncation_and_empty_clips_stay_safe() {
    let doc = doc_with_events(vec![event(0.0, "zero", &[])], true);
    let clip = "idle".into();

    let just_over = MAX_PLAYBACK_EVENTS as f64 + 1.0;
    assert_eq!(
        advance_events(&doc, &clip, 0.0, just_over).unwrap_err(),
        PlaybackError::AdvanceTooLarge {
            from_s: 0.0,
            to_s: just_over,
            max_events: MAX_PLAYBACK_EVENTS
        }
    );
    // Extreme finite ranges fail the same way instead of looping or allocating.
    assert_eq!(
        advance_events(&doc, &clip, 0.0, f64::MAX).unwrap_err(),
        PlaybackError::AdvanceTooLarge {
            from_s: 0.0,
            to_s: f64::MAX,
            max_events: MAX_PLAYBACK_EVENTS
        }
    );
    // An advance that starts and ends after the absolute clock is huge is also
    // rejected explicitly rather than rounded to a loop index.
    let huge_from = 1.0e16;
    let huge_to = 1.0e16 + 4.0;
    assert_eq!(
        advance_events(&doc, &clip, huge_from, huge_to).unwrap_err(),
        PlaybackError::AdvanceTooLarge {
            from_s: huge_from,
            to_s: huge_to,
            max_events: MAX_PLAYBACK_EVENTS
        }
    );

    // With no events, a huge looping advance allocates nothing and is safe.
    let empty = doc_with_events(Vec::new(), true);
    let batch = advance_events(&empty, &clip, 0.0, 1.0e300).unwrap();
    assert!(batch.events.is_empty());
    assert_eq!(batch.to_s, 1.0e300);
}

#[test]
fn playback_results_and_errors_are_serializable_and_deterministic() {
    let doc = doc_with_events(vec![event(0.25, "a", &[("x", "1")])], true);
    let clip = "idle".into();
    let first = advance_events(&doc, &clip, 0.0, 1.5).unwrap();
    let second = advance_events(&doc, &clip, 0.0, 1.5).unwrap();
    assert_eq!(first, second);
    let json = serde_json::to_string(&first).unwrap();
    let restored: EventBatch = serde_json::from_str(&json).unwrap();
    assert_eq!(first, restored);

    let error = advance_events(&doc, &clip, 1.0, 0.0).unwrap_err();
    let json = serde_json::to_string(&error).unwrap();
    assert!(json.contains("\"kind\":\"invalid_time_range\""));
    let restored: PlaybackError = serde_json::from_str(&json).unwrap();
    assert_eq!(error, restored);
}
