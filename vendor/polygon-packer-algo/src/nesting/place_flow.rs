use crate::clipper::constants::CLIPPER_SCALE;
use crate::clipper::utils::{apply_nfps, get_combined_nfps, get_final_nfp};
use crate::geometry::point::Point;
use crate::nesting::nfp_wrapper::NFPWrapper;
use crate::nesting::place_content::PlaceContent;
use crate::nesting::polygon_node::PolygonNode;
use crate::utils::almost_equal::AlmostEqual;
use crate::utils::bit_ops::join_u16;
use crate::utils::math::write_uint32_to_f32;
use crate::utils::number::Number;

const NFP_INFO_START_INDEX: usize = 2;

/// How far inside a no-fit polygon, or outside the sheet's inner-fit polygon,
/// a position may lie and still be taken, in clipper units. Positions come off
/// an integer grid, so one that only touches a boundary can read as a unit or
/// two across it.
const POSITION_SLACK: f64 = 4.0;

/// The no-fit polygons of one placed part against the part being placed, moved
/// to where the placed part is. More than one loop when the polygon has holes.
pub type PlacedNfp = Vec<Vec<Point<i32>>>;

#[wasm_bindgen::prelude::wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = log)]
    fn console_log(s: &str);
}

pub(crate) fn debug_log(s: &str) {
    #[cfg(target_arch = "wasm32")]
    console_log(s);
    #[cfg(not(target_arch = "wasm32"))]
    println!("{}", s);
}

/// Convert Int32Array polygon points to f32 memory segment, scaling down by CLIPPER_SCALE
fn to_mem_seg(polygon: &[Point<i32>]) -> Vec<f32> {
    let point_count = polygon.len();
    let mut result = vec![0.0f32; point_count << 1];
    let scale = CLIPPER_SCALE as f32;

    for i in 0..point_count {
        result[i << 1] = polygon[i].x as f32 / scale;
        result[(i << 1) + 1] = polygon[i].y as f32 / scale;
    }

    result
}

/// Get first placement position by finding leftmost point in bin NFP
/// Takes f32 buffer directly from nfp_cache
pub fn get_first_placement(nfp_buffer: &[f32], first_point: &Point<f32>) -> Vec<f32> {
    let mut position_x = f32::NAN;
    let mut position_y = f32::NAN;

    // Read NFP count from buffer (u32 bits at index 1)
    if nfp_buffer.len() < 2 {
        return vec![position_x, position_y];
    }

    let nfp_count = nfp_buffer[1].to_bits() as usize;

    let mut offset = NFP_INFO_START_INDEX;

    for _ in 0..nfp_count {
        if offset >= nfp_buffer.len() {
            break;
        }

        // Read compressed info (offset and size)
        let compressed_info = nfp_buffer[offset].to_bits();
        offset += 1;

        use crate::utils::bit_ops::get_u16;
        let data_offset = get_u16(compressed_info, 1) as usize;
        let size = get_u16(compressed_info, 0) as usize;
        let point_count = size >> 1;

        if data_offset + size > nfp_buffer.len() {
            continue;
        }

        for j in 0..point_count {
            let x_offset = data_offset + (j << 1);
            let y_offset = x_offset + 1;

            if y_offset >= nfp_buffer.len() {
                break;
            }

            let x = nfp_buffer[x_offset] - first_point.x;
            let y = nfp_buffer[y_offset] - first_point.y;

            if position_x.is_nan() || x < position_x {
                position_x = x;
                position_y = y;
            }
        }
    }

    vec![position_x, position_y]
}

/// Calculates optimal placement data for a polygon within the available space
///
/// This function evaluates all possible positions within the final NFP (No-Fit Polygon)
/// to find the best placement that minimizes area usage and respects boundaries.
///
/// # Arguments
/// * `final_nfp` - The combined NFP defining valid placement regions
/// * `placed_nfps` - No-fit polygons of the placed parts, to check each position against
/// * `bin_nfp` - The sheet's inner-fit polygon, to check each position against
/// * `placed` - Already placed polygons to avoid collision
/// * `node` - The polygon node being placed
/// * `placement` - Current placement attempt data
/// * `first_point` - Reference point for positioning
/// * `input_y` - Y-coordinate constraint for placement
///
/// # Returns
/// * `Vec<f32>` - Placement data [x, y, width, area, min_x] for the optimal position
pub fn get_placement_data(
    final_nfp: &Vec<Vec<Point<i32>>>,
    placed_nfps: &[PlacedNfp],
    bin_nfp: &[Vec<Point<i32>>],
    placed: &[PolygonNode],
    node: &PolygonNode,
    placement: &[f32],
    first_point: &Point<f32>,
    input_y: f32,
) -> Vec<f32> {
    let mut position_x = f32::NAN;
    let mut position_y = input_y;
    let mut min_width = 0.0f32;
    let mut min_area = f32::NAN;
    let mut min_x = f32::NAN;
    let mut cur_area: f32;
    let mut tmp_point = Point::<f32>::new(None, None);

    // Bounds of the placed parts and of the node are fixed, so compute them once
    // instead of re-scanning every placed point for each candidate position.
    let (mut placed_min_x, mut placed_min_y) = (f32::INFINITY, f32::INFINITY);
    let (mut placed_max_x, mut placed_max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for m in 0..placed.len() {
        let off_x = placement[m << 1];
        let off_y = placement[(m << 1) + 1];
        for p in placed[m].mem_seg.chunks_exact(2) {
            placed_min_x = placed_min_x.min(p[0] + off_x);
            placed_min_y = placed_min_y.min(p[1] + off_y);
            placed_max_x = placed_max_x.max(p[0] + off_x);
            placed_max_y = placed_max_y.max(p[1] + off_y);
        }
    }
    let (mut node_min_x, mut node_min_y) = (f32::INFINITY, f32::INFINITY);
    let (mut node_max_x, mut node_max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for p in node.mem_seg.chunks_exact(2) {
        node_min_x = node_min_x.min(p[0]);
        node_min_y = node_min_y.min(p[1]);
        node_max_x = node_max_x.max(p[0]);
        node_max_y = node_max_y.max(p[1]);
    }

    for j in 0..final_nfp.len() {
        let nfp_size = final_nfp[j].len();
        let mem_seg1 = to_mem_seg(&final_nfp[j]);

        if f32::abs_polygon_area(&mem_seg1) < 2.0 {
            continue;
        }

        for k in 0..nfp_size {
            tmp_point.x = mem_seg1[k << 1] - first_point.x;
            tmp_point.y = mem_seg1[(k << 1) + 1] - first_point.y;

            let width = placed_max_x.max(node_max_x + tmp_point.x)
                - placed_min_x.min(node_min_x + tmp_point.x);
            let height = placed_max_y.max(node_max_y + tmp_point.y)
                - placed_min_y.min(node_min_y + tmp_point.y);
            // weigh width more, to help compress in direction of gravity
            cur_area = width * 2.0 + height;

            if (min_area.is_nan()
                || cur_area < min_area
                || (min_area.almost_equal(cur_area, Some(f32::tol()))
                    && (min_x.is_nan() || tmp_point.x < min_x)))
                && is_free_position(&final_nfp[j][k], placed_nfps, bin_nfp)
            {
                min_area = cur_area;
                min_width = width;
                position_x = tmp_point.x;
                position_y = tmp_point.y;
                min_x = tmp_point.x;
            }
        }
    }

    if !position_x.is_nan() {
        vec![min_width, position_y, position_x]
    } else {
        vec![min_width, position_y]
    }
}

/// Convert NFPWrapper to clipper format (Vec<Vec<Point<i32>>>)
fn nfp_to_clipper(nfp_wrapper: &NFPWrapper) -> Vec<Vec<Point<i32>>> {
    let nfp_count = nfp_wrapper.count();
    let mut result = Vec::with_capacity(nfp_count);

    for i in 0..nfp_count {
        let mem_seg = nfp_wrapper.get_nfp_mem_seg(i);
        let point_count = mem_seg.len() >> 1;
        let mut polygon = Vec::with_capacity(point_count);

        for j in 0..point_count {
            let x = (mem_seg[j << 1] * CLIPPER_SCALE as f32).round() as i32;
            let y = (mem_seg[(j << 1) + 1] * CLIPPER_SCALE as f32).round() as i32;
            polygon.push(Point { x, y });
        }

        result.push(polygon);
    }

    result
}

/// The no-fit polygons of every placed part against `path`, each moved to
/// where its part was placed, in clipper units.
pub fn get_placed_nfps(
    place_content: &PlaceContent,
    placed: &[PolygonNode],
    path: &PolygonNode,
    placement: &[f32],
) -> Vec<PlacedNfp> {
    let mut result: Vec<PlacedNfp> = Vec::with_capacity(placed.len());

    // Collect and apply all NFPs from placed nodes
    for (i, placed_node) in placed.iter().enumerate() {
        let key = PolygonNode::generate_nfp_cache_key(
            place_content.rotations(),
            false,
            placed_node,
            path,
        );

        if let Some(nfp_cache_value) = place_content.nfp_cache().get(&key) {
            // Get offset point from placement
            let offset_x = placement[i << 1];
            let offset_y = placement[(i << 1) + 1];
            let offset = Point {
                x: offset_x,
                y: offset_y,
            };

            // Apply NFPs with offset
            result.push(apply_nfps(nfp_cache_value.clone(), &offset));
        }
    }

    result
}

/// Calculate combined NFPs from placed nodes
/// Rust port of calculateCombinedNfps from TypeScript
pub fn calculate_combined_nfps(placed_nfps: &[PlacedNfp]) -> Vec<Vec<Point<i32>>> {
    let total_nfps: Vec<Vec<Point<i32>>> = placed_nfps.iter().flatten().cloned().collect();

    // Combine all NFPs using union
    get_combined_nfps(&total_nfps)
}

/// Get final NFPs by combining placed nodes' NFPs and subtracting from bin NFP
/// Rust port of ClipperWrapper.getFinalNfps
/// Computes the final NFP by combining all relevant NFPs and subtracting from bin NFP
///
/// This function combines NFPs from all placed polygons and performs a difference
/// operation with the bin NFP to determine the valid placement region.
///
/// # Arguments
/// * `placed_nfps` - No-fit polygons of the placed parts, from `get_placed_nfps`
/// * `clipper_bin_nfp` - The bin's NFP in clipper format
///
/// # Returns
/// * `Vec<Vec<Point<i32>>>` - The final valid placement regions
pub fn get_final_nfps(
    placed_nfps: &[PlacedNfp],
    clipper_bin_nfp: &Vec<Vec<Point<i32>>>,
) -> Vec<Vec<Point<i32>>> {
    // Calculate combined NFP
    let combined_nfp = calculate_combined_nfps(placed_nfps);

    if combined_nfp.is_empty() {
        return Vec::new();
    }

    // Get final NFP by subtracting combined NFP from bin NFP
    get_final_nfp(&combined_nfp, clipper_bin_nfp)
}

/// Winding number of the loops around the point, and whether the point is
/// within the slack of one of their edges.
fn locate(loops: &[Vec<Point<i32>>], point: &Point<i32>) -> (i32, bool) {
    let (px, py) = (point.x as i64, point.y as i64);
    let slack_squared = POSITION_SLACK * POSITION_SLACK;
    let mut winding = 0;
    let mut is_near = false;

    for polygon in loops {
        let count = polygon.len();

        for i in 0..count {
            let (a, b) = (&polygon[i], &polygon[(i + 1) % count]);
            let (ax, ay, bx, by) = (a.x as i64, a.y as i64, b.x as i64, b.y as i64);
            let cross = (bx - ax) * (py - ay) - (px - ax) * (by - ay);

            if ay <= py {
                if by > py && cross > 0 {
                    winding += 1;
                }
            } else if by <= py && cross < 0 {
                winding -= 1;
            }

            if !is_near {
                let (dx, dy) = ((bx - ax) as f64, (by - ay) as f64);
                let length_squared = dx * dx + dy * dy;
                let t = if length_squared == 0.0 {
                    0.0
                } else {
                    ((((px - ax) as f64) * dx + ((py - ay) as f64) * dy) / length_squared)
                        .clamp(0.0, 1.0)
                };
                let (ox, oy) = ((px - ax) as f64 - t * dx, (py - ay) as f64 - t * dy);

                is_near = ox * ox + oy * oy <= slack_squared;
            }
        }
    }

    (winding, is_near)
}

/// Whether the part may be placed with its reference point at `point`: on the
/// sheet (inside its inner-fit polygon) and inside no placed part's no-fit
/// polygon, each to within the slack.
///
/// The free region that candidate positions are taken from is that same set,
/// worked out by the clipper. This asks the question of each polygon directly,
/// so a vertex the clipper should not have produced (a stray crossing, or the
/// tip of a zero-width spike left along two nearly parallel edges) is not
/// taken as a place for the part.
pub fn is_free_position(
    point: &Point<i32>,
    placed_nfps: &[PlacedNfp],
    bin_nfp: &[Vec<Point<i32>>],
) -> bool {
    let (winding, is_near) = locate(bin_nfp, point);

    if winding == 0 && !is_near {
        return false;
    }

    placed_nfps.iter().all(|loops| {
        let (winding, is_near) = locate(loops, point);

        winding == 0 || is_near
    })
}

/// Creates the final result buffer containing placement data and fitness score
///
/// This function serializes the placement results into a compact f32 buffer
/// that can be returned to the WebAssembly caller.
///
/// # Arguments
/// * `placements` - Array of placement positions for each polygon
/// * `path_items` - Array of path item data for each polygon
/// * `fitness` - Fitness score of the placement solution
///
/// # Returns
/// * `Vec<f32>` - Serialized result buffer containing fitness and placement data
pub fn get_result(placements: &[Vec<f32>], path_items: &[Vec<u32>], fitness: f32) -> Vec<f32> {
    let placement_count = path_items.len();
    let mut info = vec![0u32; placement_count];
    let mut total_size = NFP_INFO_START_INDEX + placement_count;
    let mut merged_size: u32;
    let mut offset: usize;
    let mut size: usize;

    for i in 0..placement_count {
        size = path_items[i].len();
        merged_size = join_u16(size as u16, total_size as u16);
        info[i] = merged_size;
        total_size += size * 3;
    }

    let mut result = vec![0.0f32; total_size];

    result[0] = fitness;
    result[1] = placement_count as f32;

    for i in 0..placement_count {
        merged_size = info[i];
        offset = (merged_size >> 16) as usize;
        size = (merged_size & 0xFFFF) as usize;

        write_uint32_to_f32(&mut result, NFP_INFO_START_INDEX + i, merged_size);

        for j in 0..size {
            write_uint32_to_f32(&mut result, offset + j, path_items[i][j]);
        }

        result[offset + size..offset + size + placements[i].len()].copy_from_slice(&placements[i]);
    }

    result
}

/// Port of TypeScript placePaths function
/// Main placement algorithm that packs polygons into bins
/// Main placement algorithm that positions polygons using NFP calculations
///
/// This function implements the core nesting algorithm that places polygons
/// one by one, using NFPs to ensure no overlaps occur. It uses a bottom-left
/// fill approach to optimize material usage.
///
/// # Arguments
/// * `buffer` - Input buffer containing polygon data and NFP cache
///
/// # Returns
/// * `Vec<f32>` - Result buffer containing placement positions and fitness score
pub fn place_paths(buffer: &[f32]) -> Vec<f32> {
    let mut place_content = PlaceContent::new();
    place_content.init(buffer);

    let mut first_point = Point::<f32> { x: 0.0, y: 0.0 };
    let mut placements: Vec<Vec<f32>> = Vec::new();
    let mut path_items: Vec<Vec<u32>> = Vec::new();
    let mut placement: Vec<f32> = Vec::new();
    let mut path_item: Vec<u32> = Vec::new();
    let mut position_y: f32 = 0.0;
    let mut fitness: f32 = 0.0;
    let mut min_width: f32 = 0.0;
    let mut placed: Vec<PolygonNode> = Vec::new();
    let mut placed_indices: Vec<usize> = Vec::new(); // Track indices to remove
    let mut sheet_index = 0;

    while place_content.node_count() > 0 {
        let (mut no_bin_nfp, mut broken_bin_nfp, mut missing_nfp, mut empty_final_nfp, mut no_position) =
            (0, 0, 0, 0, 0);
        let mut missing_pairs: Vec<String> = Vec::new();
        placed.clear();
        placed_indices.clear();
        placement.clear();
        path_item.clear();
        fitness += 1.0; // add 1 for each new bin opened (lower fitness is better)

        let node_count = place_content.node_count();

        for i in 0..node_count {
            let node = place_content.node_at(i).clone();

            // Get first point from node's mem_seg
            if node.mem_seg.len() >= 2 {
                first_point.x = node.mem_seg[0];
                first_point.y = node.mem_seg[1];
            }

            let path_key = place_content.get_path_key(i);

            // Get bin NFP
            let bin_nfp_option = place_content.get_bin_nfp(i);
            if bin_nfp_option.is_none() {
                no_bin_nfp += 1;
                continue;
            }

            let bin_nfp_f32 = bin_nfp_option.unwrap();
            let bin_nfp = NFPWrapper::new(bin_nfp_f32);

            // Part unplaceable, skip
            if bin_nfp.is_broken() {
                broken_bin_nfp += 1;
                continue;
            }
            if place_content.get_nfp_error(&placed, &node) {
                missing_nfp += 1;
                if missing_pairs.len() < 5 {
                    let culprits = placed.iter().filter(|p| {
                        let key = PolygonNode::generate_nfp_cache_key(place_content.rotations(), false, p, &node);
                        !place_content.nfp_cache().contains_key(&key)
                    }).count();
                    missing_pairs.push(format!(
                        "part {} @{}deg missing NFP vs {}/{} placed",
                        node.source, node.rotation, culprits, placed.len()
                    ));
                }
                continue;
            }

            if placed.is_empty() {
                let placement_data = get_first_placement(bin_nfp_f32, &first_point);

                if placement_data.len() >= 2 {
                    position_y = placement_data[1];

                    path_item.push(path_key);
                    placement.push(placement_data[0]);
                    placement.push(placement_data[1]);
                    placed.push(node.clone());
                    placed_indices.push(i);
                }

                continue;
            }

            // Get final NFP
            let placed_nfps = get_placed_nfps(&place_content, &placed, &node, &placement);
            // Convert bin NFP to clipper format
            let clipper_bin_nfp = nfp_to_clipper(&bin_nfp);
            let final_nfp = get_final_nfps(&placed_nfps, &clipper_bin_nfp);

            if final_nfp.is_empty() {
                empty_final_nfp += 1;
                continue;
            }

            // Get placement data
            let placement_data = get_placement_data(
                &final_nfp,
                &placed_nfps,
                &clipper_bin_nfp,
                &placed,
                &node,
                &placement,
                &first_point,
                position_y,
            );

            min_width = placement_data[0];
            position_y = placement_data[1];

            if placement_data.len() == 3 {
                placed.push(node.clone());
                placed_indices.push(i);
                path_item.push(path_key);
                placement.push(placement_data[2]);
                placement.push(placement_data[1]);
            } else {
                no_position += 1;
            }
        }

        debug_log(&format!(
            "[nest] sheet {}: placed {}/{}; skipped: no bin NFP {}, broken bin NFP {}, missing pair NFP {}, empty final NFP {}, no position {}{}",
            sheet_index, placed.len(), node_count, no_bin_nfp, broken_bin_nfp, missing_nfp, empty_final_nfp, no_position,
            if missing_pairs.is_empty() { String::new() } else { format!("; e.g. {}", missing_pairs.join("; ")) }
        ));
        sheet_index += 1;

        if min_width != 0.0 {
            // Bin area is signed (negative for a clockwise bin); unsigned it rewards wider layouts.
            fitness += min_width / place_content.area().abs();
        }

        // Remove placed nodes (remove from highest index to lowest to maintain index validity)
        for i in (0..placed_indices.len()).rev() {
            place_content.remove_node_at(placed_indices[i]);
        }

        if placement.is_empty() {
            break; // something went wrong
        }

        placements.push(placement.clone());
        path_items.push(path_item.clone());
    }

    // There were parts that couldn't be placed
    fitness += (place_content.node_count() << 1) as f32;

    get_result(&placements, &path_items, fitness)
}
