/// Stagger order for a row of equal-weight chips (`centreOutOrder` in
/// `components/ui/ai-suggestions.tsx`): each index's distance from the middle
/// of the row, so entrance delays radiate outwards from the centre instead of
/// sweeping in reading order.
pub fn centre_out_order(count: usize) -> Vec<f64> {
    let middle = (count as f64 - 1.0) / 2.0;
    (0..count)
        .map(|index| (index as f64 - middle).abs())
        .collect()
}
