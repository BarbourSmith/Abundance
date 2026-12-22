//! Cleaning a part's outline before it is nested must leave its shape alone.
//!
//! The cleanup drops a vertex that lies on the line through its two
//! neighbours. It measured the distance to that line mirrored through the
//! origin instead, and parts are centred on the origin, so a corner on one
//! side of a part's bounding box whose two neighbours are both on the opposite
//! side sat exactly on the mirrored line and was dropped. A dart lost its
//! point and was nested as the small triangle at its back, and other parts
//! were then laid across the rest of it.

use polygon_packer::clipper::utils::clean_polygon;
use polygon_packer::clipper_wrapper::{clean_node_inner, generate_tree};
use polygon_packer::geometry::point::Point;

type Pt = (f64, f64);

fn polygon(points: &[(i32, i32)]) -> Vec<Point<i32>> {
    points
        .iter()
        .map(|&(x, y)| Point::new(Some(x), Some(y)))
        .collect()
}

fn flat(points: &[Pt]) -> Vec<f32> {
    points
        .iter()
        .flat_map(|&(x, y)| [x as f32, y as f32])
        .collect()
}

fn pairs(values: &[f32]) -> Vec<Pt> {
    values
        .chunks_exact(2)
        .map(|p| (p[0] as f64, p[1] as f64))
        .collect()
}

fn has_vertex(outline: &[Pt], x: f64, y: f64) -> bool {
    outline
        .iter()
        .any(|p| (p.0 - x).abs() < 0.011 && (p.1 - y).abs() < 0.011)
}

fn is_inside(outline: &[Pt], p: Pt) -> bool {
    let mut inside = false;
    let mut j = outline.len() - 1;

    for i in 0..outline.len() {
        let (a, b) = (outline[i], outline[j]);

        if (a.1 > p.1) != (b.1 > p.1) && p.0 < (b.0 - a.0) * (p.1 - a.1) / (b.1 - a.1) + a.0 {
            inside = !inside;
        }

        j = i;
    }

    inside
}

/// Distance from a point to the nearest edge of the outline.
fn distance(outline: &[Pt], p: Pt) -> f64 {
    let mut nearest = f64::INFINITY;

    for i in 0..outline.len() {
        let (a, b) = (outline[i], outline[(i + 1) % outline.len()]);
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let length_squared = dx * dx + dy * dy;
        let t = if length_squared == 0.0 {
            0.0
        } else {
            (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length_squared).clamp(0.0, 1.0)
        };

        let (ox, oy) = (p.0 - (a.0 + t * dx), p.1 - (a.1 + t * dy));

        nearest = nearest.min((ox * ox + oy * oy).sqrt());
    }

    nearest
}

fn disc(radius: f64, sides: usize) -> Vec<Pt> {
    (0..sides)
        .map(|k| {
            let angle = 2.0 * std::f64::consts::PI * k as f64 / sides as f64;

            (radius * angle.cos(), radius * angle.sin())
        })
        .collect()
}

/// A dart centred on the origin: its point is on the right of its bounding
/// box and the two corners next to it are on the left.
const DART: [Pt; 4] = [(-100.0, -60.0), (100.0, 0.0), (-100.0, 60.0), (-60.0, 0.0)];

/// The same idea with a notch in its back.
const ARROWHEAD: [Pt; 6] = [
    (-80.0, -50.0),
    (80.0, 0.0),
    (-80.0, 50.0),
    (-80.0, 10.0),
    (-40.0, 0.0),
    (-80.0, -10.0),
];

#[test]
fn a_corner_opposite_its_neighbours_is_kept() {
    // In clipper units, cleaned to the 0.1 that Cut Layout asks for.
    let dart = polygon(&[(-10000, -6000), (10000, 0), (-10000, 6000), (-6000, 0)]);

    assert_eq!(clean_polygon(&dart, 10.0).len(), 4);

    let cleaned = pairs(&clean_node_inner(&flat(&DART), 0.1));
    assert_eq!(cleaned.len(), 4, "the dart keeps its four corners: {:?}", cleaned);
    assert!(has_vertex(&cleaned, 100.0, 0.0), "the dart keeps its point: {:?}", cleaned);

    let cleaned = pairs(&clean_node_inner(&flat(&ARROWHEAD), 0.1));
    assert_eq!(cleaned.len(), 6, "the arrowhead keeps its six corners: {:?}", cleaned);
    assert!(has_vertex(&cleaned, 80.0, 0.0), "the arrowhead keeps its point: {:?}", cleaned);
}

/// The whole preparation of parts, as the packer runs it: cleaned, grown by
/// half the spacing, cleaned again.
#[test]
fn a_dart_is_nested_whole() {
    let values = flat(&DART);
    let sizes = [DART.len() as u16];

    let nodes = generate_tree(&values, &sizes, 0, 0.1);
    assert_eq!(nodes.len(), 1);
    let outline = pairs(&nodes[0].mem_seg);
    assert!(has_vertex(&outline, 100.0, 0.0), "without spacing: {:?}", outline);

    let nodes = generate_tree(&values, &sizes, 8, 0.1);
    assert_eq!(nodes.len(), 1);
    let outline = pairs(&nodes[0].mem_seg);

    for corner in DART {
        assert!(
            is_inside(&outline, corner),
            "grown by half the spacing the outline holds the corner {:?}: {:?}",
            corner,
            outline
        );
    }
}

#[test]
fn points_on_a_straight_edge_are_dropped() {
    let square = polygon(&[(0, 0), (500, 0), (1000, 0), (1000, 1000), (400, 1000), (0, 1000)]);
    let cleaned = clean_polygon(&square, 10.0);

    assert_eq!(cleaned.len(), 4, "{:?}", cleaned);
}

#[test]
fn points_closer_than_the_tolerance_are_merged() {
    // 5 units apart with a tolerance of 10.
    let outline = polygon(&[(0, 0), (1000, 0), (1000, 1000), (1003, 1004), (0, 1000)]);
    let cleaned = clean_polygon(&outline, 10.0);

    assert_eq!(cleaned.len(), 4, "{:?}", cleaned);
}

/// The last point is a spike whose two sides end 5 units apart, on the first
/// point and the one before last. Taking the spike out removes the last and
/// the first point together; the index of the point to go on from was not
/// moved down for the first one and ran past the end.
#[test]
fn a_spike_at_the_end_of_the_outline_is_cut_off() {
    let outline = polygon(&[(0, 0), (1000, 0), (1000, 1000), (0, 1000), (0, 5), (-500, -300)]);
    let cleaned = clean_polygon(&outline, 10.0);

    assert_eq!(
        cleaned,
        polygon(&[(1000, 0), (1000, 1000), (0, 1000), (0, 5)])
    );
}

/// Curves stay curves. The tolerance is in the project's units, so the same
/// disc is tried at a size in millimetres and at a size in inches; dropping
/// every vertex within 0.1 of the line through its neighbours would make the
/// second one a triangle.
#[test]
fn curves_keep_their_shape() {
    for (radius, sides) in [(100.0, 360), (100.0, 72), (20.0, 48), (2.0, 72), (0.75, 48)] {
        let original = disc(radius, sides);
        let cleaned = pairs(&clean_node_inner(&flat(&original), 0.1));

        assert!(cleaned.len() >= 3, "radius {}: {:?}", radius, cleaned);

        // The engine works on a grid of 0.01 and merges points closer than the
        // tolerance, so allow for that and no more.
        let worst = original
            .iter()
            .map(|&p| distance(&cleaned, p))
            .fold(0.0, f64::max);

        assert!(
            worst < 0.03,
            "a disc of radius {} with {} sides is off by {:.3} after cleaning ({} points left)",
            radius,
            sides,
            worst,
            cleaned.len()
        );
    }
}
