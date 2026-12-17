//! Selective acceptance of proposed transform-key edits.
//!
//! A caller compares a live document with another version, turns the
//! differences into an explicit list of [`ProposedKeyEdit`] entries, and names
//! the channels and inclusive intervals it wants to take with
//! [`ProposedEditSelection`]. [`apply_proposed_edits`] then applies exactly the
//! selected entries and nothing else.
//!
//! The contract later MCP surfaces rely on:
//!
//! - An edit is considered only when one selection names its clip, node and
//!   channel and its source time lies inside that selection's inclusive
//!   `start_s..=end_s`. Every other edit is ignored, so a proposed removal
//!   outside the selection never deletes a key.
//! - Omission never deletes: a key survives unless a selected `remove` names
//!   it, and a proposed edit list that omits a key leaves it untouched.
//! - A selected `move` must land inside the same selection it came from. A
//!   destination outside that interval is `invalid_argument`, because the
//!   caller did not select the destination range.
//! - A selected `set` upserts one key at its own time. Other channels, keys
//!   outside every selected interval, clip metadata and document metadata stay
//!   exactly as they were.
//! - Locks are enforced on the whole command by the store: a locked bone,
//!   track, key or time range that the selected edits would change refuses the
//!   command and leaves the document, revision and both history stacks
//!   untouched.
//! - Selected edits commit as one revision, so one undo reverts all of them.

use avengine_animator_schema::{AnimDocument, ClipId, Interpolation, NodeId, TransformChannel};
use serde::{Deserialize, Serialize};

use crate::{
    Command, CommandError, KeyValue, apply_command_unlocked, check_finite_time, check_node_exists,
    frame_time,
};

/// One explicit key change proposed against the current document.
///
/// The wire form is internally tagged by `kind`, matching the store's command
/// envelope: `{"kind": "set", ...}`, `{"kind": "move", ...}` or
/// `{"kind": "remove", ...}`. A proposal never implies the deletion of a key it
/// does not mention.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProposedKeyEdit {
    /// Insert or replace one key at `time_s`.
    Set {
        clip: ClipId,
        node: NodeId,
        channel: TransformChannel,
        time_s: f64,
        value: KeyValue,
        #[serde(default)]
        interpolation: Interpolation,
    },
    /// Retime one existing key from `from_time_s` to `to_time_s`.
    Move {
        clip: ClipId,
        node: NodeId,
        channel: TransformChannel,
        from_time_s: f64,
        to_time_s: f64,
    },
    /// Remove one existing key at `time_s`.
    Remove {
        clip: ClipId,
        node: NodeId,
        channel: TransformChannel,
        time_s: f64,
    },
}

impl ProposedKeyEdit {
    fn clip(&self) -> &ClipId {
        match self {
            Self::Set { clip, .. } | Self::Move { clip, .. } | Self::Remove { clip, .. } => clip,
        }
    }

    fn node(&self) -> &NodeId {
        match self {
            Self::Set { node, .. } | Self::Move { node, .. } | Self::Remove { node, .. } => node,
        }
    }

    fn channel(&self) -> TransformChannel {
        match self {
            Self::Set { channel, .. }
            | Self::Move { channel, .. }
            | Self::Remove { channel, .. } => *channel,
        }
    }

    /// The time the edit is selected by: its own time, or a move's source.
    fn source_time(&self) -> f64 {
        match self {
            Self::Set { time_s, .. } | Self::Remove { time_s, .. } => *time_s,
            Self::Move { from_time_s, .. } => *from_time_s,
        }
    }

    fn destination_time(&self) -> Option<f64> {
        match self {
            Self::Move { to_time_s, .. } => Some(*to_time_s),
            Self::Set { .. } | Self::Remove { .. } => None,
        }
    }

    fn all_times(&self) -> impl Iterator<Item = f64> {
        let source = Some(self.source_time());
        source.into_iter().chain(self.destination_time())
    }

    fn address(&self) -> String {
        format!(
            "{}:{}:{:?}@{}",
            self.clip().as_str(),
            self.node().as_str(),
            self.channel(),
            frame_time(self.source_time())
        )
    }

    fn into_command(self) -> Command {
        match self {
            Self::Set {
                clip,
                node,
                channel,
                time_s,
                value,
                interpolation,
            } => Command::SetKeyframe {
                clip,
                node,
                channel,
                time_s,
                value,
                interpolation,
            },
            Self::Move {
                clip,
                node,
                channel,
                from_time_s,
                to_time_s,
            } => Command::MoveKeyframe {
                clip,
                node,
                channel,
                from_time_s,
                to_time_s,
            },
            Self::Remove {
                clip,
                node,
                channel,
                time_s,
            } => Command::RemoveKeyframe {
                clip,
                node,
                channel,
                time_s,
            },
        }
    }
}

/// One selected channel interval of one clip track.
///
/// `channels` names the transform channels the caller accepts, and
/// `start_s..=end_s` is the inclusive time selection. An empty `channels` list
/// selects nothing. The interval must be finite and inside the clip duration.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProposedEditSelection {
    pub clip: ClipId,
    pub node: NodeId,
    pub channels: Vec<TransformChannel>,
    pub start_s: f64,
    pub end_s: f64,
}

impl ProposedEditSelection {
    fn contains(&self, time_s: f64) -> bool {
        self.start_s <= time_s && time_s <= self.end_s
    }

    fn matches(&self, edit: &ProposedKeyEdit) -> bool {
        self.clip == *edit.clip()
            && self.node == *edit.node()
            && self.channels.contains(&edit.channel())
    }
}

/// Apply only the selected channels and intervals of `edits` to `document`.
///
/// Returns the number of applied edits. The caller must already hold a staged
/// clone when this runs through [`Command::ApplyProposedEdits`]; the store then
/// validates and commits that clone once, which gives atomic rollback, one
/// revision and one undo step. Selecting nothing applies nothing and succeeds.
pub fn apply_proposed_edits(
    document: &mut AnimDocument,
    edits: &[ProposedKeyEdit],
    selections: &[ProposedEditSelection],
) -> Result<usize, CommandError> {
    validate_selections(document, selections)?;

    let mut commands = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for edit in edits {
        let Some(selection) = select(document, edit, selections)? else {
            continue;
        };
        validate_selected_edit(document, edit, selection)?;
        let address = edit.address();
        if seen.contains(&address) {
            return Err(CommandError::invalid_argument(format!(
                "proposed edits repeat keyframe {address}"
            )));
        }
        seen.push(address);
        commands.push(edit.clone().into_command());
    }

    let applied = commands.len();
    let mut metrics = Vec::new();
    for command in commands {
        apply_command_unlocked(document, command, &mut metrics)?;
    }
    Ok(applied)
}

/// Resolve which selection accepts `edit`.
///
/// `Ok(None)` means no selection names the edit's clip, node, channel and
/// source time, so it is ignored. A selected move whose destination is not
/// inside the accepting selection is rejected instead of crossing the boundary.
fn select<'a>(
    document: &AnimDocument,
    edit: &ProposedKeyEdit,
    selections: &'a [ProposedEditSelection],
) -> Result<Option<&'a ProposedEditSelection>, CommandError> {
    let source = edit.source_time();
    let matching: Vec<&ProposedEditSelection> = selections
        .iter()
        .filter(|selection| selection.matches(edit) && selection.contains(source))
        .collect();
    let Some(first) = matching.first() else {
        return Ok(None);
    };
    if let Some(destination) = edit.destination_time() {
        if let Some(selection) = matching
            .iter()
            .find(|selection| selection.contains(destination))
        {
            return Ok(Some(selection));
        }
        let duration = clip_duration(document, edit.clip())?;
        if !destination.is_finite() || destination < 0.0 || destination > duration {
            return Err(CommandError::invalid_argument(format!(
                "proposed move of {}:{}:{:?} to {} is outside clip {} 0..={duration}",
                edit.clip().as_str(),
                edit.node().as_str(),
                edit.channel(),
                frame_time(destination),
                edit.clip().as_str()
            )));
        }
        return Err(CommandError::invalid_argument(format!(
            "proposed move of {}:{}:{:?} from {} to {} crosses its selection boundary {}..={}",
            edit.clip().as_str(),
            edit.node().as_str(),
            edit.channel(),
            frame_time(source),
            frame_time(destination),
            frame_time(first.start_s),
            frame_time(first.end_s)
        )));
    }
    Ok(Some(first))
}

fn validate_selections(
    document: &AnimDocument,
    selections: &[ProposedEditSelection],
) -> Result<(), CommandError> {
    for selection in selections {
        let duration = clip_duration(document, &selection.clip)?;
        check_node_exists(document, &selection.node)?;
        check_finite_time("selection start_s", selection.start_s)?;
        check_finite_time("selection end_s", selection.end_s)?;
        if selection.start_s < 0.0
            || selection.end_s < selection.start_s
            || selection.end_s > duration
        {
            return Err(CommandError::invalid_argument(format!(
                "selection {}:{} must be an inclusive interval inside 0..={duration} with start_s <= end_s",
                selection.clip.as_str(),
                selection.node.as_str()
            )));
        }
    }
    Ok(())
}

fn validate_selected_edit(
    document: &AnimDocument,
    edit: &ProposedKeyEdit,
    selection: &ProposedEditSelection,
) -> Result<(), CommandError> {
    let duration = clip_duration(document, edit.clip())?;
    check_node_exists(document, edit.node())?;
    for time_s in edit.all_times() {
        check_finite_time("proposed edit time_s", time_s)?;
        if time_s < 0.0 || time_s > duration {
            return Err(CommandError::invalid_argument(format!(
                "proposed edit {}:{}:{}@{} is outside clip {} 0..={duration}",
                edit.clip().as_str(),
                edit.node().as_str(),
                format_args!("{:?}", edit.channel()),
                frame_time(time_s),
                edit.clip().as_str()
            )));
        }
    }
    if let Some(destination) = edit.destination_time()
        && !selection.contains(destination)
    {
        return Err(CommandError::invalid_argument(format!(
            "proposed move of {}:{}:{:?} to {} crosses its selection boundary {}..={}",
            edit.clip().as_str(),
            edit.node().as_str(),
            edit.channel(),
            frame_time(destination),
            frame_time(selection.start_s),
            frame_time(selection.end_s)
        )));
    }
    Ok(())
}

fn clip_duration(document: &AnimDocument, clip: &ClipId) -> Result<f64, CommandError> {
    document
        .clips
        .iter()
        .find(|entry| &entry.id == clip)
        .map(|entry| entry.duration_s)
        .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))
}
