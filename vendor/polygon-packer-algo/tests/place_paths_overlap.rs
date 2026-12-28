//! A placement step that used to put one part on top of three others.
//!
//! `data/overlapping_placement.json` is the input of one generation of a real
//! Cut Layout run. With it `place_paths` returned three sheets and counted all
//! twelve parts as placed, with part 6 lying across parts 0, 2 and 4 on the
//! first sheet. The no-fit polygons in the input are right; the union of them
//! was not (see `free_region.rs` for that step on its own).

use polygon_packer::nesting::place_content::PlaceContent;
use polygon_packer::nesting::place_flow::place_paths;
use polygon_packer::nesting::polygon_node::PolygonNode;

type Pt = (f64, f64);

/// The engine works on a grid of 0.01, so parts that touch may read as a few
/// hundredths inside each other. Anything deeper than this is an overlap.
const TOLERANCE: f64 = 0.05;

struct Placed {
    source: i32,
    outline: Vec<Pt>,
}

/// The buffer `place_paths` reads. The fixture holds what the browser passes to
/// `calculate_chunk_wasm`: a word with the chunk's length, then the chunk.
fn load_input() -> Vec<f32> {
    let json: serde_json::Value =
        serde_json::from_str(include_str!("data/overlapping_placement.json"))
            .expect("the fixture is JSON");
    let words: Vec<f32> = json["inputBits"]
        .as_array()
        .expect("inputBits is an array")
        .iter()
        .map(|word| f32::from_bits(word.as_u64().expect("a 32-bit word") as u32))
        .collect();

    assert_eq!(
        words[0].to_bits() as usize,
        words.len() - 1,
        "the fixture is a single chunk"
    );

    words[1..].to_vec()
}

/// Sheets of placed parts, each as the outline the engine nested (the part
/// grown by half the spacing, turned and moved to where it was put).
fn read_layout(result: &[f32], nodes: &[PolygonNode], rotations: u32) -> Vec<Vec<Placed>> {
    let sheet_count = result[1] as usize;
    let mut sheets = Vec::with_capacity(sheet_count);

    for i in 0..sheet_count {
        let info = result[2 + i].to_bits();
        let offset = (info >> 16) as usize;
        let size = (info & 0xFFFF) as usize;
        let mut sheet = Vec::with_capacity(size);

        for j in 0..size {
            let key = result[offset + j].to_bits();
            let source = (key >> 16) as i32;
            let rotation_index = key & 0xFFFF;
            let x = result[offset + size + (j << 1)] as f64;
            let y = result[offset + size + (j << 1) + 1] as f64;
            let node = nodes
                .iter()
                .find(|node| {
                    node.source == source
                        && PolygonNode::to_rotation_index(node.rotation, rotations)
                            == rotation_index
                })
                .expect("a placed part is one of the input's parts");
            let outline = node
                .mem_seg
                .chunks_exact(2)
                .map(|p| (p[0] as f64 + x, p[1] as f64 + y))
                .collect();

            sheet.push(Placed { source, outline });
        }

        sheets.push(sheet);
    }

    sheets
}

/// Signed distance of `p` from the line through `a` and `b`.
fn side(a: Pt, b: Pt, p: Pt) -> f64 {
    let length = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();

    if length == 0.0 {
        return 0.0;
    }

    ((b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0)) / length
}

fn segments_cross(a1: Pt, a2: Pt, b1: Pt, b2: Pt) -> bool {
    let apart = |s1: f64, s2: f64| {
        (s1 > TOLERANCE && s2 < -TOLERANCE) || (s1 < -TOLERANCE && s2 > TOLERANCE)
    };

    apart(side(a1, a2, b1), side(a1, a2, b2)) && apart(side(b1, b2, a1), side(b1, b2, a2))
}

fn is_inside(polygon: &[Pt], p: Pt) -> bool {
    let mut inside = false;
    let mut j = polygon.len() - 1;

    for i in 0..polygon.len() {
        let (a, b) = (polygon[i], polygon[j]);

        if (a.1 > p.1) != (b.1 > p.1) && p.0 < (b.0 - a.0) * (p.1 - a.1) / (b.1 - a.1) + a.0 {
            inside = !inside;
        }

        j = i;
    }

    inside
}

fn distance_to_segment(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length_squared = dx * dx + dy * dy;
    let t = if length_squared == 0.0 {
        0.0
    } else {
        (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length_squared).clamp(0.0, 1.0)
    };

    ((p.0 - (a.0 + t * dx)).powi(2) + (p.1 - (a.1 + t * dy)).powi(2)).sqrt()
}

/// Inside the polygon and further than the tolerance from its outline.
fn is_well_inside(polygon: &[Pt], p: Pt) -> bool {
    is_inside(polygon, p)
        && (0..polygon.len()).all(|i| {
            distance_to_segment(p, polygon[i], polygon[(i + 1) % polygon.len()]) > TOLERANCE
        })
}

/// A point inside the polygon: the middle of its widest crossing of the
/// horizontal line halfway between its two lowest distinct heights.
fn interior_point(polygon: &[Pt]) -> Option<Pt> {
    let mut heights: Vec<f64> = polygon.iter().map(|p| p.1).collect();
    heights.sort_by(|a, b| a.partial_cmp(b).unwrap());
    heights.dedup();

    if heights.len() < 2 {
        return None;
    }

    let y = (heights[0] + heights[1]) / 2.0;
    let mut crossings = Vec::new();
    let mut j = polygon.len() - 1;

    for i in 0..polygon.len() {
        let (a, b) = (polygon[i], polygon[j]);

        if (a.1 > y) != (b.1 > y) {
            crossings.push(a.0 + (y - a.1) * (b.0 - a.0) / (b.1 - a.1));
        }

        j = i;
    }

    crossings.sort_by(|a, b| a.partial_cmp(b).unwrap());
    crossings
        .chunks_exact(2)
        .max_by(|a, b| (a[1] - a[0]).partial_cmp(&(b[1] - b[0])).unwrap())
        .map(|span| ((span[0] + span[1]) / 2.0, y))
}

/// Whether a corner, the middle of an edge or an inner point of `part` lies
/// well inside `other`.
fn reaches_into(part: &[Pt], other: &[Pt]) -> bool {
    (0..part.len()).any(|i| {
        let (a, b) = (part[i], part[(i + 1) % part.len()]);

        is_well_inside(other, a) || is_well_inside(other, ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0))
    }) || interior_point(part).map_or(false, |p| is_well_inside(other, p))
}

fn overlap(a: &[Pt], b: &[Pt]) -> bool {
    let edges_cross = (0..a.len()).any(|i| {
        (0..b.len()).any(|j| {
            segments_cross(a[i], a[(i + 1) % a.len()], b[j], b[(j + 1) % b.len()])
        })
    });

    edges_cross || reaches_into(a, b) || reaches_into(b, a)
}

#[test]
fn placement_step_keeps_parts_apart() {
    let input = load_input();
    let mut content = PlaceContent::new();
    content.init(&input);

    let nodes: Vec<PolygonNode> = (0..content.node_count())
        .map(|i| content.node_at(i).clone())
        .collect();
    assert_eq!(nodes.len(), 12, "the fixture has 12 parts");

    let result = place_paths(&input);
    let sheets = read_layout(&result, &nodes, content.rotations());
    let mut overlaps = Vec::new();

    for (index, sheet) in sheets.iter().enumerate() {
        for i in 0..sheet.len() {
            for j in (i + 1)..sheet.len() {
                if overlap(&sheet[i].outline, &sheet[j].outline) {
                    overlaps.push(format!(
                        "sheet {}: parts {} and {}",
                        index, sheet[i].source, sheet[j].source
                    ));
                }
            }
        }
    }

    assert!(
        overlaps.is_empty(),
        "parts placed on top of each other: {}",
        overlaps.join("; ")
    );

    let mut placed: Vec<i32> = sheets.iter().flatten().map(|part| part.source).collect();
    placed.sort();
    assert_eq!(
        placed,
        (0..12).collect::<Vec<i32>>(),
        "every part is placed exactly once"
    );
}
