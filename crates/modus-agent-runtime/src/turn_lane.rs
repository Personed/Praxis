//! Host-independent admission decision for the per-session prompt turn lane.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnLaneAdmission {
    Immediate,
    Start,
    Wait,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TurnLaneAdmissionFacts {
    pub exclusive_start: bool,
    pub is_streaming: bool,
    pub delivery: String,
    pub has_output_tracker: bool,
    pub lane_waiting: usize,
    pub lane_holders: usize,
    pub preflight_reserved: bool,
}

pub fn turn_lane_admission(facts: &TurnLaneAdmissionFacts) -> TurnLaneAdmission {
    if !facts.exclusive_start
        && facts.is_streaming
        && (facts.delivery != "normal" || facts.has_output_tracker)
        && facts.lane_waiting == 0
    {
        return TurnLaneAdmission::Immediate;
    }
    let must_wait = !facts.exclusive_start && facts.lane_holders > 0;
    if must_wait && facts.preflight_reserved {
        return TurnLaneAdmission::Immediate;
    }
    if must_wait {
        TurnLaneAdmission::Wait
    } else {
        TurnLaneAdmission::Start
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TurnLaneCounters {
    pub holders: usize,
    pub waiting: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnLaneBeginAction {
    JoinImmediate,
    StartNow,
    WaitForPrevious,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TurnLaneBeginPlan {
    pub action: TurnLaneBeginAction,
    pub lane: Option<TurnLaneCounters>,
}

/// Pure counter transition for registering a prompt in the serialized lane.
/// The promise tail itself remains a host concern; immediate streaming joins
/// bypass the lane without mutating it, while start/wait registrations always hold it.
pub fn turn_lane_begin(
    lane: Option<TurnLaneCounters>,
    admission: TurnLaneAdmission,
) -> TurnLaneBeginPlan {
    if admission == TurnLaneAdmission::Immediate {
        return TurnLaneBeginPlan {
            action: TurnLaneBeginAction::JoinImmediate,
            lane,
        };
    }
    let next = TurnLaneCounters {
        holders: lane.map_or(0, |value| value.holders) + 1,
        waiting: lane.map_or(0, |value| value.waiting)
            + usize::from(admission == TurnLaneAdmission::Wait),
    };
    TurnLaneBeginPlan {
        action: if admission == TurnLaneAdmission::Wait {
            TurnLaneBeginAction::WaitForPrevious
        } else {
            TurnLaneBeginAction::StartNow
        },
        lane: Some(next),
    }
}

/// Pure counter transition after a waiting prompt observes the previous tail settle.
pub fn turn_lane_waiting_finished(lane: TurnLaneCounters) -> TurnLaneCounters {
    TurnLaneCounters {
        holders: lane.holders,
        waiting: lane.waiting - 1,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TurnLaneFinishPlan {
    pub lane: TurnLaneCounters,
    pub remove: bool,
}

/// Pure counter/removal transition after a lane holder finishes its turn.
pub fn turn_lane_finish(lane: TurnLaneCounters, same_entry: bool) -> TurnLaneFinishPlan {
    let next = TurnLaneCounters {
        holders: lane.holders - 1,
        waiting: lane.waiting,
    };
    TurnLaneFinishPlan {
        lane: next,
        remove: next.holders == 0 && same_entry,
    }
}
