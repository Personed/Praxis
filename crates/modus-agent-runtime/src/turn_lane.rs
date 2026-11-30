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
