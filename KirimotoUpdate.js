import { Engine } from "./engine.js";
import GlobalVariables from "./src/js/globalvariables.js";

// Every Engine shares one Kiri worker, and creating an Engine restarts it, which
// breaks any job already running. So we keep one Engine, load each new mesh into
// it (Engine.clear() only works with the Kiri UI), and run jobs one at a time.
//
// public/worker.js is Kiri:Moto 4.7.3 with one function changed (search it for
// "Abundance"), so that openings with curved sides that go all the way through
// a part aren't cleared out like pockets. Carry that over to a newer Kiri:Moto;
// tests/gcode-through-openings.test.js fails without it.
let sharedEngine = null;
let queue = Promise.resolve();

// Per-part limit, counted from when the job leaves the queue
const JOB_TIMEOUT_MS = 60000;

const getEngine = () => {
  if (!sharedEngine) {
    sharedEngine = new Engine({ workURL: "/worker.js" });
  }
  return sharedEngine;
};

const runWithTimeout = (args) => {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      // A hung job never settles, so drop the engine: the next job's new Engine
      // restarts the worker, which stops this one and lets the queue move on
      sharedEngine = null;
      reject(
        new Error(
          `G-code generation timed out after ${JOB_TIMEOUT_MS / 1000}s`,
        ),
      );
    }, JOB_TIMEOUT_MS);
  });
  return Promise.race([runGcodeJob(...args), timeout]).finally(() =>
    clearTimeout(timer),
  );
};

const generateGcode = (...args) => {
  const job = queue.then(() => runWithTimeout(args));
  queue = job.catch(() => {});
  return job;
};

const runGcodeJob = (
  stlUrl,
  centerPos,
  toolSize,
  passes,
  speed,
  cutThrough,
  spindleSpeed, // rpm, sent as M3 S<rpm> at the start of each op
  progressCallback,
  tool,
  flats,
) => {
  return new Promise((resolve, reject) => {
    const kiriEngine = getEngine();
    const stock_offset = {
      x: 3,
      y: 3,
      z: -0.01,
    };
    const plunge = speed;

    if (!passes || passes <= 0) {
      reject(new Error("'passes' must be greater than 0."));
      return;
    }
    if (!stlUrl) {
      reject(new Error("STL URL is not available."));
      return;
    }
    // Track slicing progress with a timer
    let slicingTimer = null;
    let slicingStartTime = null;
    let slicingProgressStart = 0.6;
    let slicingProgressEnd = 0.8;

    const startSlicingProgress = () => {
      slicingStartTime = Date.now();
      let currentProgress = slicingProgressStart;

      slicingTimer = setInterval(() => {
        const elapsed = Date.now() - slicingStartTime;
        // Gradually increase progress over time, with diminishing returns
        // This creates a more realistic progress feel during slicing
        const timeBasedProgress = Math.min(
          0.18,
          0.18 * (1 - Math.exp(-elapsed / 10000)),
        ); // Exponential approach to 0.18 (80%-60%)
        currentProgress = slicingProgressStart + timeBasedProgress;

        if (progressCallback && currentProgress < slicingProgressEnd) {
          progressCallback(currentProgress);
        }
      }, 500); // Update every 500ms during slicing
    };

    const stopSlicingProgress = () => {
      if (slicingTimer) {
        clearInterval(slicingTimer);
        slicingTimer = null;
      }
    };

    kiriEngine.setListener((message) => {
      // Check if message contains slicing progress information
      if (message && typeof message === "object") {
        if (message.progress !== undefined && slicingStartTime) {
          // If Kiri:Moto provides progress during slicing, use it
          const slicingProgress =
            slicingProgressStart +
            (slicingProgressEnd - slicingProgressStart) * message.progress;
          if (progressCallback) progressCallback(slicingProgress);
        }
      }
    });

    // Engine.load() never settles if the STL fails to parse, which would block
    // every queued job, so fetch the STL ourselves and use parse(), which rejects
    fetch(stlUrl)
      .then((response) => response.arrayBuffer())
      .then((data) => kiriEngine.parse(data))
      .then((eng) => {
        // Loading into the reused widget swaps its geometry but keeps cached
        // shadows and bounds from the previous part; clear them
        eng.widget.setModified();
        eng.setTopOffset(0); // load() does this; parse() doesn't
        eng.widget.boundingBoxNeedsUpdate = true; // Ensure bounding box is updated
        if (progressCallback) progressCallback(0.1); // 10% - STL loaded

        eng.setMode("CAM");
        const bounds = eng.widget.getBoundingBox();
        eng.setOrigin(-centerPos[0], centerPos[1], bounds.max.z);
        // Determine if project uses metric units
        const projectUnits = GlobalVariables.topLevelMolecule?.unitsKey || "MM";
        const isMetric = projectUnits === "MM";

        // cutThrough is always applied in Kiri units (mm). Convert if necessary
        const CUT_THROUGH = isMetric ? cutThrough : cutThrough * 25.4;

        eng.setTools([
          {
            id: 1000,
            number: 1,
            type: "endmill",
            name: "endmill",
            metric: isMetric,
            shaft_diam: toolSize,
            shaft_len: 1,
            flute_diam: toolSize,
            flute_len: 2,
            taper_tip: 0,
            order: 5,
          },
        ]);

        if (progressCallback) progressCallback(0.25); // 25% - Tools set

        const down = (bounds.dim.z + CUT_THROUGH) / passes;
        const stepOver = 0.8;
        // camZAnchor is only for UI
        //eng.setOrigin(bounds.mid.x, bounds.mid.y, bounds.max.z);

        // camStockOffset is only reliable in UI
        eng.setStock({
          x: bounds.dim.x + stock_offset.x,
          y: bounds.dim.y + stock_offset.y,
          z: bounds.dim.z + stock_offset.z,
        });

        eng.setProcess({
          camDepthFirst: true,
          camEaseAngle: 40,
          camEaseDown: true,
          camOriginTop: true,
          camOriginCenter: true,
          camStockOffset: false,
          camToolInit: true,
          camZClearance: 5,
          //zBottom: -bounds.max.z - CUT_THROUGH,
          ops: [
            {
              all: false,
              disabled: false,
              down: down,
              flats: true,
              inside: true,
              leave: 0,
              leavez: 0,
              omitthru: true,
              ov_botz: 0,
              ov_conv: false,
              ov_topz: 0,
              plunge: plunge,
              rate: speed,
              spindle: spindleSpeed,
              step: stepOver,
              tool: 1000,
              type: "rough",
              voids: false,
            },
            /*{
              disabled: false,
              down: 0,
              flats: flats,
              leave: 0,
              leavez: 0,
              mode: "clear",
              ov_botz: 0,
              ov_conv: false,
              ov_topz: bounds.max.z,
              plunge: plunge,
              rate: speed,
              shadow: true,
              spindle: spindleSpeed,
              step: stepOver,
              tool: 1000,
              type: "area",
            },*/
            {
              disabled: false,
              dogbones: false,
              down: down,
              inside: true,
              omitthru: false,
              omitvoid: false,
              outside: false,
              ov_botz: -CUT_THROUGH,
              ov_conv: true,
              ov_topz: 0,
              plunge: plunge,
              rate: speed,
              spindle: spindleSpeed,
              step: stepOver,
              steps: 1,
              tool: 1000,
              top: false,
              type: "outline",
              wide: false,
            },
            {
              disabled: false,
              dogbones: false,
              down: down,
              inside: false,
              omitthru: false,
              omitvoid: true,
              outside: true,
              ov_botz: -CUT_THROUGH,
              ov_conv: true,
              ov_topz: 0,
              plunge: plunge,
              rate: speed,
              spindle: spindleSpeed,
              step: stepOver,
              steps: 1,
              tool: 1000,
              top: false,
              type: "outline",
              wide: false,
            },
          ],
        });

        const unitsCommand =
          projectUnits === "MM"
            ? "G21 ; set units to MM (required)"
            : "G20 ; set units to inches (required)";
        //
        return eng.setDevice({
          mode: "CAM",
          internal: 0,
          bedHeight: 2.5,
          bedWidth: 678.18,
          bedDepth: 1524,
          maxHeight: 150,
          // Kiri lowers any faster spindle speed to this without saying so, so
          // keep it at the speed asked for. The machine has its own limit.
          spindleMax: spindleSpeed,
          gcodePre: [unitsCommand, "G90 ; absolute position mode (required)"],
          gcodePost: ["M05 ; spindle off", "M30 ; program end"],
          gcodeDwell: ["G4 P{time} ; dwell for {time}ms"],
          gcodeSpindle: ["M3 S{speed} ; spindle on at {spindle} rpm"],
          gcodeChange: [
            "M05 ; spindle off",
            "M6 T{tool} ; change tool to '{tool_name}'",
            "G37; get tool offset with ETS",
          ],
          gcodeFExt: "nc",
          gcodeSpace: true,
          gcodeStrip: false,
          deviceName: "Tormach.24R",
          useLaser: false,
        });
      })
      .then((eng) => {
        if (progressCallback) progressCallback(0.5); // 50% - Process set

        startSlicingProgress();
        return eng.slice();
      })
      .then((eng) => {
        stopSlicingProgress();
        if (progressCallback) progressCallback(0.9); // 80% - Slicing done
        return eng.prepare();
      })
      .then((eng) => {
        if (progressCallback) progressCallback(0.95); // 95% - Preparing for export
        return eng.export();
      })
      .then((gcode) => {
        resolve(gcode);
      })
      .catch((error) => {
        // Ensure timer is cleaned up on error
        stopSlicingProgress();
        console.error("Kiri:Moto Error:", error);
        // Start the next job with a fresh worker in case this one left it in a bad state
        sharedEngine = null;
        reject(error);
      })
      .finally(() => {
        // Clean up the temporary URL after generation
        setTimeout(() => URL.revokeObjectURL(stlUrl), 1000);
      });
  });
};

Object.assign(window, {
  generateGcode,
});
