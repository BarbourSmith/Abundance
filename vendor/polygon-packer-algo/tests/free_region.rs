//! The region a part may be placed in, and the positions taken from it.
//!
//! The placement step unions the no-fit polygons of the parts already on a
//! sheet, subtracts the union from the sheet's inner-fit polygon and takes the
//! vertices of what is left as the positions the next part may go to. A hole
//! in that union, or a stray vertex in what is left, puts a part on top of
//! others, and the engine then scores the layout as its best.
//!
//! Each named case below is one way that used to happen. The last two tests
//! run the same checks over generated polygons: first ones like real parts
//! give, no-fit polygons of one family of parts lined up so that their long
//! edges lie a unit or two apart on the engine's integer grid, then irregular
//! ones scattered over each other.

use polygon_packer::clipper::utils::{get_combined_nfps, get_final_nfp};
use polygon_packer::geometry::point::Point;
use polygon_packer::nesting::place_flow::is_free_position;

type Polygon = Vec<Point<i32>>;

/// Points nearer than this to an edge are not judged: results are rounded to
/// the integer grid and may differ from the exact answer by a unit or two.
const TOLERANCE: f64 = 4.0;

fn polygon(points: &[(i32, i32)]) -> Polygon {
    points
        .iter()
        .map(|&(x, y)| Point::new(Some(x), Some(y)))
        .collect()
}

/// Winding number of the polygon around the point.
fn winding(polygon: &[Point<i32>], x: i64, y: i64) -> i32 {
    let mut result = 0;

    for i in 0..polygon.len() {
        let a = &polygon[i];
        let b = &polygon[(i + 1) % polygon.len()];
        let (x1, y1, x2, y2) = (a.x as i64, a.y as i64, b.x as i64, b.y as i64);
        let cross = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1);

        if y1 <= y {
            if y2 > y && cross > 0 {
                result += 1;
            }
        } else if y2 <= y && cross < 0 {
            result -= 1;
        }
    }

    result
}

fn is_inside(polygons: &[Polygon], x: i64, y: i64) -> bool {
    polygons.iter().map(|p| winding(p, x, y)).sum::<i32>() != 0
}

fn distance(polygon: &[Point<i32>], x: i64, y: i64) -> f64 {
    let (px, py) = (x as f64, y as f64);
    let mut nearest = f64::INFINITY;

    for i in 0..polygon.len() {
        let a = &polygon[i];
        let b = &polygon[(i + 1) % polygon.len()];
        let (x1, y1) = (a.x as f64, a.y as f64);
        let (dx, dy) = (b.x as f64 - x1, b.y as f64 - y1);
        let length_squared = dx * dx + dy * dy;
        let t = if length_squared == 0.0 {
            0.0
        } else {
            (((px - x1) * dx + (py - y1) * dy) / length_squared).clamp(0.0, 1.0)
        };

        let (ox, oy) = (px - (x1 + t * dx), py - (y1 + t * dy));

        nearest = nearest.min((ox * ox + oy * oy).sqrt());
    }

    nearest
}

fn is_near(polygons: &[Polygon], x: i64, y: i64) -> bool {
    polygons.iter().any(|p| distance(p, x, y) <= TOLERANCE)
}

/// What is wrong with the union of `clips` and with `subject` minus that
/// union, judged at `samples` and around every vertex of the results.
fn problems(clips: &[Polygon], subject: &Polygon, samples: &[(i64, i64)]) -> Vec<String> {
    let clips = clips.to_vec();
    let subjects = vec![subject.clone()];
    let combined = get_combined_nfps(&clips);
    let free = get_final_nfp(&combined, &subjects);
    let mut found = Vec::new();

    // Points beside the vertices of the results, where a wrong vertex shows.
    let mut beside_vertices = Vec::new();

    for result in [&combined, &free] {
        for point in result.iter().flatten() {
            for (dx, dy) in [(9, 7), (-9, 7), (9, -7), (-9, -7)] {
                beside_vertices.push((point.x as i64 + dx, point.y as i64 + dy));
            }
        }
    }

    let points = samples
        .iter()
        .map(|&point| (point, true))
        .chain(beside_vertices.iter().map(|&point| (point, false)));

    for ((x, y), is_sample) in points {
        if is_near(&clips, x, y) || is_near(&subjects, x, y) {
            continue;
        }

        // Non-zero filling: what counts is the windings of all polygons added up.
        let in_clips = is_inside(&clips, x, y);
        let in_subject = is_inside(&subjects, x, y);

        if !is_near(&combined, x, y) && is_inside(&combined, x, y) != in_clips {
            found.push(format!(
                "union is {} at ({}, {})",
                if in_clips { "missing" } else { "filled" },
                x,
                y
            ));
        }

        if is_near(&free, x, y) {
            continue;
        }

        let is_free = in_subject && !in_clips;

        // The engine drops pockets of free region smaller than a tenth of a
        // square unit on purpose, and those lie beside vertices: there, only
        // free region that should not exist counts.
        if is_inside(&free, x, y) != is_free && (is_sample || !is_free) {
            found.push(format!(
                "difference is {} at ({}, {})",
                if is_free { "missing" } else { "filled" },
                x,
                y
            ));
        }
    }

    // What the placement step relies on: the vertices of the free region are
    // the positions it may choose, and it asks `is_free_position` about each.
    // None it would take may lie inside a no-fit polygon or off the sheet.
    let placed_nfps: Vec<Vec<Polygon>> = clips.iter().map(|clip| vec![clip.clone()]).collect();

    for point in free.iter().flatten() {
        let (x, y) = (point.x as i64, point.y as i64);

        if !is_free_position(point, &placed_nfps, &subjects) {
            continue;
        }

        if clips
            .iter()
            .any(|clip| winding(clip, x, y) != 0 && distance(clip, x, y) > TOLERANCE)
        {
            found.push(format!(
                "a position inside a no-fit polygon is taken: ({}, {})",
                x, y
            ));
        }

        if !is_inside(&subjects, x, y) && !is_near(&subjects, x, y) {
            found.push(format!("a position off the sheet is taken: ({}, {})", x, y));
        }
    }

    found
}

/// The step that went wrong in `place_paths_overlap.rs`: the no-fit polygons
/// of the four parts already on the sheet, at their places, in clipper units
/// (hundredths), and the region the fifth part's reference point may lie in.
/// Three of them share their right-hand edge to within two units.
#[test]
fn stacked_no_fit_polygons_leave_no_room() {
    #[rustfmt::skip]
    let no_fit = vec![
        polygon(&[
            (5539, -76525), (23546, -76525), (41551, -76525), (41815, -76262), (42077, -75997),
            (42080, 264), (42080, 76526), (41815, 76790), (41552, 77054), (21040, 77054),
            (527, 77054), (263, 76790), (0, 76526), (0, 69023), (0, 61673), (1, 61208),
            (3, 60895), (2509, -7563), (5015, -76020), (5277, -76273),
        ]),
        polygon(&[
            (24074, -76526), (42078, -76526), (49892, -76526), (118352, -74018), (118614, -73754),
            (118867, -73492), (118869, 2769), (118869, 20776), (118606, 21040), (118341, 21304),
            (42080, 21304), (21568, 21304), (21303, 21040), (21039, 20776), (21039, 263),
            (21039, -7086), (21041, -7550), (23547, -76009), (23811, -76273),
        ]),
        polygon(&[
            (24074, -55486), (42078, -55486), (42570, -55486), (49892, -55484), (118352, -52978),
            (118614, -52714), (118867, -52452), (118869, 23809), (118869, 41815), (118606, 42080),
            (118341, 42344), (42080, 42344), (21568, 42344), (21303, 42080), (21039, 41815),
            (21039, 21303), (21039, 13953), (21041, 13488), (23547, -54969), (23811, -55233),
        ]),
        polygon(&[
            (24074, -34447), (100336, -34447), (118340, -34447), (118605, -34183), (118867, -33919),
            (118869, 42343), (118869, 62855), (118606, 63119), (118341, 63383), (97830, 63383),
            (90784, 63383), (90015, 63381), (21556, 60875), (21292, 60611), (21039, 60349),
            (21039, 42343), (21039, 34993), (21041, 34528), (23547, -33930), (23811, -34194),
        ]),
    ];
    // Lies wholly inside the second no-fit polygon: the part does not fit on this sheet.
    let allowed = polygon(&[(21040, 264), (110540, 264), (110540, 4384), (21040, 4384)]);

    let combined = get_combined_nfps(&no_fit);
    let free = get_final_nfp(&combined, &vec![allowed.clone()]);

    assert!(
        free.is_empty(),
        "nowhere is free, but the engine found {:?}",
        free
    );

    // A grid over everything, including the wedge the union used to lose
    // (between x 81801 and 118869 around y 13488).
    let mut samples = Vec::new();
    for x in (-1000..=120000).step_by(1700) {
        for y in (-78000..=78000).step_by(1900) {
            samples.push((x as i64, y as i64));
        }
    }

    let found = problems(&no_fit, &allowed, &samples);
    assert!(found.is_empty(), "{}", found[..found.len().min(5)].join("; "));
}

/// Samples on a grid over the polygons' bounding box.
fn grid(clips: &[Polygon], subject: &Polygon, columns: i64, rows: i64) -> Vec<(i64, i64)> {
    let points = || clips.iter().flatten().chain(subject.iter());
    let min_x = points().map(|p| p.x as i64).min().unwrap() - 50;
    let max_x = points().map(|p| p.x as i64).max().unwrap() + 50;
    let min_y = points().map(|p| p.y as i64).min().unwrap() - 50;
    let max_y = points().map(|p| p.y as i64).max().unwrap() + 50;
    let mut samples = Vec::new();

    for column in 0..=columns {
        for row in 0..=rows {
            samples.push((
                min_x + (max_x - min_x) * column / columns,
                min_y + (max_y - min_y) * row / rows,
            ));
        }
    }

    samples
}

/// The first polygon's level edge from (-1, -100) to (865, -100) ends in a
/// corner where the outline dips, and the outline comes back to that height in
/// a second corner at (5000, -100). The side of the other polygon crosses the
/// level edge at x = 200. After closing the second corner the sweep started
/// over from its first edge, met the level edge again and closed it as a
/// corner too, so the crossing was put at the level edge's far end: the union
/// lost the triangle (200, -100), (865, -100), (200, -900).
#[test]
fn level_edge_beside_a_corner_keeps_its_crossing() {
    #[rustfmt::skip]
    let dipped = polygon(&[
        (865, -100), (3000, -50), (5000, -100), (5000, 500), (-1, 500), (-1, -100),
    ]);
    let crossing = polygon(&[(200, -900), (7000, -900), (7000, 300), (200, 300)]);
    let clips = vec![dipped, crossing];
    let sheet = polygon(&[(-500, -1200), (8000, -1200), (8000, 800), (-500, 800)]);

    assert!(
        is_inside(&get_combined_nfps(&clips), 300, -300),
        "(300, -300) is inside the second polygon, so inside the union"
    );

    let found = problems(&clips, &sheet, &grid(&clips, &sheet, 80, 60));
    assert!(found.is_empty(), "{}", found[..found.len().min(5)].join("; "));
}

/// Two polygons side by side that share part of an edge (x = 23140). Their
/// outlines are merged during the sweep and then joined along the shared edge.
/// The join compared the numbers of the records the points were first added
/// to, took one polygon for two and emptied it: the union came back empty.
#[test]
fn polygons_sharing_an_edge_stay_in_the_union() {
    #[rustfmt::skip]
    let right = polygon(&[
        (24957, 14936), (30074, 14935), (46278, 14934), (46278, 15067), (46278, 43128),
        (46278, 44811), (25686, 44815), (23140, 44813), (23140, 44610), (23139, 16659),
    ]);
    #[rustfmt::skip]
    let left = polygon(&[
        (1820, 14937), (6936, 14936), (23140, 14935), (23140, 15068), (23140, 43129),
        (23140, 44812), (2548, 44816), (2, 44814), (2, 44612), (2, 16660),
    ]);
    let clips = vec![right, left];
    let sheet = polygon(&[(-2000, 10000), (50000, 10000), (50000, 50000), (-2000, 50000)]);

    assert!(
        !get_combined_nfps(&clips).is_empty(),
        "the union of two polygons is not empty"
    );

    let found = problems(&clips, &sheet, &grid(&clips, &sheet, 80, 60));
    assert!(found.is_empty(), "{}", found[..found.len().min(5)].join("; "));
}

/// The long edges of the second and fourth polygon near y = 33865 are nearly
/// parallel and cross at (39167, 33866), inside the first polygon. The clipper
/// leaves a spike of no width along them, and its tip, 1,222 units inside the
/// first polygon, is a vertex of the free region. No clipping on an integer
/// grid is free of such vertices, so the placement step checks each position
/// itself.
#[test]
fn spike_tip_inside_a_no_fit_polygon_is_not_a_position() {
    #[rustfmt::skip]
    let clips = vec![
        polygon(&[
            (39183, 0), (65051, -3), (75111, -1), (77255, 2014), (77257, 31625), (77255, 79938),
            (77255, 82128), (50395, 82132), (39424, 82130), (37945, 79420), (37945, 928),
        ]),
        polygon(&[
            (10833, -1), (13948, 1), (36798, 0), (39286, 2), (39284, 25480), (39286, 31853),
            (39287, 33866), (18848, 33862), (9666, 33864), (9665, -1),
        ]),
        polygon(&[
            (-8522, 0), (-5407, 2), (17443, 1), (19931, 2), (19929, 25482), (19931, 31854),
            (19932, 33867), (-507, 33864), (-9689, 33865), (-9690, 0),
        ]),
        polygon(&[
            (17686, 0), (20801, 2), (43651, 1), (46139, 2), (46137, 25482), (46139, 31854),
            (46140, 33867), (25701, 33864), (16519, 33865), (16518, 0),
        ]),
        polygon(&[
            (24609, 0), (27724, 2), (50574, 1), (53062, 3), (53060, 25481), (53062, 31854),
            (53063, 33867), (32624, 33864), (23442, 33864), (23441, 0),
        ]),
        polygon(&[
            (-10224, 1), (-7110, 3), (15741, 2), (18229, 3), (18227, 25483), (18228, 31855),
            (18230, 33868), (-2210, 33865), (-11391, 33867), (-11392, 1),
        ]),
    ];
    let sheet = polygon(&[(-5213, 17695), (45038, 17695), (45038, 53405), (-5213, 53405)]);
    let placed_nfps: Vec<Vec<Polygon>> = clips.iter().map(|clip| vec![clip.clone()]).collect();
    let sheets = vec![sheet.clone()];

    assert!(!is_free_position(&Point::new(Some(39167), Some(33866)), &placed_nfps, &sheets));

    let found = problems(&clips, &sheet, &grid(&clips, &sheet, 80, 60));
    assert!(found.is_empty(), "{}", found[..found.len().min(5)].join("; "));
}

/// What `is_free_position` lets through: on the sheet and outside every
/// no-fit polygon, with a few units of slack for the integer grid.
#[test]
fn free_positions_are_on_the_sheet_and_outside_every_no_fit_polygon() {
    let sheet = vec![polygon(&[(0, 0), (10000, 0), (10000, 8000), (0, 8000)])];
    // A no-fit polygon with a hole: a part may sit inside the hole.
    let with_hole = vec![
        polygon(&[(2000, 2000), (6000, 2000), (6000, 6000), (2000, 6000)]),
        polygon(&[(3000, 3000), (3000, 5000), (5000, 5000), (5000, 3000)]),
    ];
    let plain = vec![polygon(&[(7000, 1000), (9000, 1000), (9000, 3000), (7000, 3000)])];
    let placed_nfps = vec![with_hole, plain];
    let free = |x: i32, y: i32| {
        is_free_position(&Point::new(Some(x), Some(y)), &placed_nfps, &sheet)
    };

    assert!(free(1000, 1000), "open sheet");
    assert!(free(0, 4000), "on the sheet's edge");
    assert!(free(2000, 4000), "touching a no-fit polygon");
    assert!(free(2003, 4000), "inside by less than the slack");
    assert!(free(4000, 4000), "inside the hole of a no-fit polygon");
    assert!(free(-3, 4000), "off the sheet by less than the slack");

    assert!(!free(2500, 4000), "inside a no-fit polygon");
    assert!(!free(8000, 2000), "inside the other no-fit polygon");
    assert!(!free(2010, 4000), "inside by more than the slack");
    assert!(!free(-10, 4000), "off the sheet");
    assert!(!free(12000, 9000), "far off the sheet");
}

/// How many generated cases the two tests at the end run. `SEEDS=200000 cargo
/// test --release --test free_region` runs more.
fn seed_count() -> u32 {
    std::env::var("SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(4000)
}

/// Small deterministic generator, so a failing case can be named by its seed.
struct Random(u32);

impl Random {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6D2B_79F5);
        let a = self.0;
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        t ^ (t >> 14)
    }

    fn int(&mut self, low: i64, high: i64) -> i64 {
        low + (self.next() % ((high - low + 1) as u32)) as i64
    }

    fn chance(&mut self, percent: u32) -> bool {
        self.next() % 100 < percent
    }
}

fn without_repeats(points: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    let mut result: Vec<(i64, i64)> = Vec::with_capacity(points.len());

    for point in points {
        if result.last() != Some(&point) {
            result.push(point);
        }
    }

    if result.len() > 1 && result.first() == result.last() {
        result.pop();
    }

    result
}

/// A rectangle with cut corners whose sides may carry a kink of a unit or two,
/// like the no-fit polygons built from outlines rounded to the integer grid.
/// Returns its points, width and height.
fn base_polygon(random: &mut Random) -> (Vec<(i64, i64)>, i64, i64) {
    let width = random.int(20000, 100000);
    let height = random.int(20000, 100000);
    let mut cut = [0i64; 8];

    for value in cut.iter_mut() {
        *value = if random.chance(60) { random.int(100, 3000) } else { 0 };
    }

    let mut points = Vec::new();
    // From `a` to `b`, sometimes with a vertex between them pushed a unit or two sideways.
    let mut side = |random: &mut Random, a: (i64, i64), b: (i64, i64), nx: i64, ny: i64| {
        points.push(a);

        let kink = if random.chance(60) {
            (if random.chance(50) { 1 } else { -1 }) * random.int(1, 2)
        } else {
            0
        };

        if kink != 0 {
            let t = random.int(10, 90);
            points.push((
                a.0 + (b.0 - a.0) * t / 100 + nx * kink,
                a.1 + (b.1 - a.1) * t / 100 + ny * kink,
            ));
        }

        points.push(b);
    };

    side(random, (cut[0], 0), (width - cut[1], 0), 0, 1);
    side(random, (width, cut[2]), (width, height - cut[3]), 1, 0);
    side(random, (width - cut[4], height), (cut[5], height), 0, 1);
    side(random, (0, height - cut[6]), (0, cut[7]), 1, 0);

    // Lean the shape by a unit or two so long sides are almost, not exactly, axis-aligned.
    let skew_x = if random.chance(50) { random.int(-2, 2) } else { 0 };
    let skew_y = if random.chance(50) { random.int(-2, 2) } else { 0 };
    let leaned = points
        .iter()
        .map(|&(x, y)| (x + skew_x * y / height, y + skew_y * x / width))
        .collect();

    (without_repeats(leaned), width, height)
}

/// Two to six such polygons, often lined up so their long sides nearly
/// coincide, a rectangle to subtract them from, and points to judge at.
fn make_case(seed: u32) -> (Vec<Polygon>, Polygon, Vec<(i64, i64)>) {
    let mut random = Random(seed);
    let count = random.int(2, 6);
    let (mut base, mut width, mut height) = base_polygon(&mut random);
    let in_a_row = random.chance(35);
    let in_a_column = !in_a_row && random.chance(55);
    let mut clips: Vec<Vec<(i64, i64)>> = Vec::new();

    for i in 0..count {
        if i > 0 && random.chance(20) {
            let next = base_polygon(&mut random);
            base = next.0;
            width = next.1;
            height = next.2;
        }

        let steps_x = [0, width, -width, width / 2, random.int(-30000, 30000)];
        let steps_y = [0, height, -height, height / 2, random.int(-30000, 30000)];
        let mut offset_x = steps_x[random.int(0, 4) as usize] + random.int(-2, 2);
        let mut offset_y = steps_y[random.int(0, 4) as usize] + random.int(-2, 2);

        if in_a_column {
            offset_x = random.int(-1, 1);
            offset_y = random.int(-40000, 40000);
        }

        if in_a_row {
            offset_y = random.int(-1, 1);
            offset_x = random.int(-40000, 40000);
        }

        // Some copies get corners moved by a unit, as truncation to the grid does.
        let jitter = random.chance(40);
        let mut moved = Vec::with_capacity(base.len());

        for &(x, y) in &base {
            let jitter_x = if jitter && random.chance(25) { random.int(-1, 1) } else { 0 };
            let jitter_y = if jitter && random.chance(25) { random.int(-1, 1) } else { 0 };
            moved.push((x + offset_x + jitter_x, y + offset_y + jitter_y));
        }

        clips.push(without_repeats(moved));
    }

    let all = || clips.iter().flatten();
    let min_x = all().map(|p| p.0).min().unwrap();
    let min_y = all().map(|p| p.1).min().unwrap();
    let max_x = all().map(|p| p.0).max().unwrap();
    let max_y = all().map(|p| p.1).max().unwrap();
    let x0 = random.int(min_x - 5000, max_x - 1000);
    let y0 = random.int(min_y - 5000, max_y - 1000);
    let x1 = x0 + random.int(1000, 90000);
    let y1 = y0 + random.int(1000, 90000);
    let subject = vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1)];
    let mut samples = Vec::with_capacity(450);

    for _ in 0..300 {
        let x = random.int(min_x.min(x0) - 100, max_x.max(x1) + 100);
        let y = random.int(min_y.min(y0) - 100, max_y.max(y1) + 100);
        samples.push((x, y));
    }

    for _ in 0..150 {
        let x = random.int(x0, x1);
        let y = random.int(y0, y1);
        samples.push((x, y));
    }

    let to_polygon = |points: &Vec<(i64, i64)>| -> Polygon {
        points
            .iter()
            .map(|&(x, y)| Point::new(Some(x as i32), Some(y as i32)))
            .collect()
    };

    (clips.iter().map(to_polygon).collect(), to_polygon(&subject), samples)
}

/// Before the fixes 83 of the first 4,000 seeds failed, the first of them 5,
/// 7, 18 and 33.
#[test]
fn union_and_difference_of_nearly_coincident_polygons() {
    let seeds = seed_count();
    let mut failures = Vec::new();

    for seed in 1..=seeds {
        let (clips, subject, samples) = make_case(seed);
        let found = problems(&clips, &subject, &samples);

        if !found.is_empty() {
            failures.push(format!("seed {}: {} ({} in all)", seed, found[0], found.len()));
        }
    }

    assert!(
        failures.is_empty(),
        "{} of {} cases wrong: {}",
        failures.len(),
        seeds,
        failures[..failures.len().min(8)].join("; ")
    );
}

/// Whether direction `a` comes before `b` going round from the positive x axis.
fn turns_before(a: (i64, i64), b: (i64, i64)) -> std::cmp::Ordering {
    let half = |v: (i64, i64)| if v.1 > 0 || (v.1 == 0 && v.0 > 0) { 0 } else { 1 };

    half(a)
        .cmp(&half(b))
        .then_with(|| (b.0 * a.1 - b.1 * a.0).cmp(&0))
}

/// Two to six irregular polygons scattered over each other, each with its
/// corners in order round a centre so its outline does not cross itself, a
/// rectangle to subtract them from, and points to judge at. Some corners are
/// moved onto a coarse grid, which gives shared heights, columns and corners.
fn make_irregular_case(seed: u32) -> (Vec<Polygon>, Polygon, Vec<(i64, i64)>) {
    let mut random = Random(seed);
    let count = random.int(2, 6);
    let mut clips: Vec<Vec<(i64, i64)>> = Vec::new();

    for _ in 0..count {
        let centre = (random.int(-40000, 40000), random.int(-40000, 40000));
        let corners = random.int(3, 12);
        let on_grid = random.chance(40);
        let mut directions: Vec<(i64, i64)> = Vec::new();

        for _ in 0..corners {
            let mut x = random.int(-45000, 45000);
            let mut y = random.int(-45000, 45000);

            if on_grid && random.chance(50) {
                x = x / 5000 * 5000;
            }

            if on_grid && random.chance(50) {
                y = y / 5000 * 5000;
            }

            if (x, y) != (0, 0) {
                directions.push((x, y));
            }
        }

        directions.sort_by(|&a, &b| turns_before(a, b));
        // One corner in each direction, or the outline would double back.
        directions.dedup_by(|a, b| a.0 * b.1 == a.1 * b.0 && a.0 * b.0 + a.1 * b.1 > 0);

        if directions.len() >= 3 {
            clips.push(
                directions
                    .iter()
                    .map(|&(x, y)| (centre.0 + x, centre.1 + y))
                    .collect(),
            );
        }
    }

    let x0 = random.int(-60000, 20000);
    let y0 = random.int(-60000, 20000);
    let x1 = x0 + random.int(1000, 90000);
    let y1 = y0 + random.int(1000, 90000);
    let subject = vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1)];
    let mut samples = Vec::with_capacity(400);

    for _ in 0..400 {
        let x = random.int(-90000, 90000);
        let y = random.int(-90000, 90000);
        samples.push((x, y));
    }

    let to_polygon = |points: &Vec<(i64, i64)>| -> Polygon {
        points
            .iter()
            .map(|&(x, y)| Point::new(Some(x as i32), Some(y as i32)))
            .collect()
    };

    (clips.iter().map(to_polygon).collect(), to_polygon(&subject), samples)
}

/// Twice the signed area: the sign tells which way round the corners go.
fn doubled_area(polygon: &Polygon) -> i64 {
    (0..polygon.len())
        .map(|i| {
            let (a, b) = (&polygon[i], &polygon[(i + 1) % polygon.len()]);

            a.x as i64 * b.y as i64 - b.x as i64 * a.y as i64
        })
        .sum()
}

/// Polygons in general position rather than the nearly coincident ones above.
#[test]
fn union_and_difference_of_irregular_polygons() {
    let seeds = seed_count();
    let mut failures = Vec::new();
    let mut cases = 0;

    for seed in 1..=seeds {
        let (clips, subject, samples) = make_irregular_case(seed);

        // Like the engine's no-fit polygons, all have to go round the same way:
        // with all its corners to one side of the centre a polygon can come out
        // the other way round, and non-zero filling would let it cancel others.
        if clips.len() < 2 || clips.iter().any(|clip| doubled_area(clip) <= 0) {
            continue;
        }

        cases += 1;

        let found = problems(&clips, &subject, &samples);

        if !found.is_empty() {
            failures.push(format!("seed {}: {} ({} in all)", seed, found[0], found.len()));
        }
    }

    assert!(cases > seeds * 3 / 4, "only {} of {} cases were usable", cases, seeds);
    assert!(
        failures.is_empty(),
        "{} of {} cases wrong: {}",
        failures.len(),
        cases,
        failures[..failures.len().min(8)].join("; ")
    );
}
