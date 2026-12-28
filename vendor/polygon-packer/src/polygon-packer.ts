import Parallel from "./parallel";
import { DisplayCallback, f32, NestConfig, u32, u8, usize } from "./types";
import BasePacker from "./base-packer";
import { judgePlacements, PlacementJudge } from "./placement-judge";

/**
 * How many layouts the engine may try before it has to start over.
 *
 * It numbers its attempts in 16 bits and uses up to two numbers per layout.
 * When they run out it begins at 0 again, so a new attempt can get the number
 * of the best one so far, which keeps its number. The engine then gives the
 * new attempt's score to the best one, thinks the new one has yet to be tried,
 * and tries it over and over.
 */
const LAYOUTS_PER_START: u32 = 2 ** 15;

/**
 * Multi-threaded polygon packer that uses Web Workers for parallel NFP calculation and placement.
 *
 * This packer distributes the computational workload across multiple worker threads,
 * making it suitable for large-scale nesting operations. It provides real-time progress
 * updates and asynchronous result callbacks.
 *
 * @example
 * ```typescript
 * const packer = new PolygonPacker();
 *
 * packer.start(
 *   config,
 *   polygons,
 *   binPolygon,
 *   (progress) => console.log(`Progress: ${progress}%`),
 *   (placement) => console.log('New placement:', placement)
 * );
 * ```
 */
export default class PolygonPacker extends BasePacker {
  #isWorking: boolean = false;

  #progress: f32 = 0;

  #workerTimer: u32 = 0;

  #paralele: Parallel = new Parallel();

  #workersReady = false;

  #chunkSize: usize = 512;

  #judge: PlacementJudge | undefined = undefined;

  #angleSplit: u8 = 1;

  #startEngine: () => void = () => {};

  #layoutsTried: u32 = 0;

  #bestScore: f32 = Infinity;

  /**
   * Starts the multi-threaded nesting process.
   *
   * This method initializes the nesting algorithm and launches worker threads
   * to perform NFP calculations and placements in parallel. Progress and results
   * are reported through callback functions. The search goes on until `stop()`.
   *
   * @param configuration - Nesting configuration parameters (spacing, rotations, etc.)
   * @param polygons - Array of polygons to nest, represented as Float32Arrays
   * @param binPolygon - The container polygon (bin) to nest shapes into
   * @param progressCallback - Optional callback invoked periodically with progress percentage (0-100)
   * @param displayCallback - Optional callback invoked when a new placement is found
   * @param judge - Optional check of every layout the engine tries, which can make a layout score worse
   *
   * @example
   * ```typescript
   * packer.start(
   *   { spacing: 0, rotations: 4 },
   *   [polygon1, polygon2],
   *   binPolygon,
   *   (progress) => updateProgressBar(progress),
   *   (result) => renderPlacement(result)
   * );
   * ```
   */
  public start(
    configuration: NestConfig,
    polygons: Float32Array[],
    binPolygon: Float32Array,
    progressCallback?: (progress: f32) => void,
    displayCallback?: DisplayCallback,
    judge?: PlacementJudge,
  ): void {
    this.#startEngine = () => super.start(configuration, polygons, binPolygon);
    this.#startEngine();

    this.#isWorking = true;
    this.#judge = judge;
    this.#angleSplit = configuration.rotations;

    const launch = () => this.#launchWorkers(displayCallback);
    if (this.#workersReady) {
      launch();
    } else {
      // stop() ended the workers of the search before this one.
      this.#setupWorkers().then(launch);
    }

    this.#workerTimer = setInterval(
      () => progressCallback(this.#progress),
      100,
    ) as unknown as u32;
  }

  /**
   * Stops the nesting process and terminates all worker threads.
   *
   * @param isClean - If true, cleans up internal state and resets the nesting algorithm.
   *                  If false, only stops workers but preserves state for potential resume.
   */
  public stop(isClean: boolean): void {
    // The workers have been running since the constructor, so end them even if
    // the search never started.
    this.#paralele.terminate();
    this.#workersReady = false;

    if (!this.#isWorking) {
      return;
    }

    this.#isWorking = false;

    if (this.#workerTimer) {
      clearInterval(this.#workerTimer);
      this.#workerTimer = 0;
    }

    if (isClean) {
      super.stop(isClean);
      this.#layoutsTried = 0;
      this.#bestScore = Infinity;
    }
  }

  protected async initWasm() {
    await super.initWasm();
    await this.#setupWorkers();
  }

  #setupWorkers(): Promise<void> {
    this.#workersReady = false;
    return new Promise((resolve) => {
      this.#paralele.start(
        new Array(this.#paralele.threadCount)
          .fill(0)
          .map(() => this.cloneWasmBuffer()),
        () => {
          this.#workersReady = true;
          resolve();
        },
        this.#onError,
      );
    });
  }

  #onSpawn = (_: usize, progress: f32): void => {
    this.#progress = progress;
  };

  #launchWorkers(displayCallback: DisplayCallback) {
    if (this.#layoutsTried === LAYOUTS_PER_START) {
      this.wasmNesting.stop();
      this.#layoutsTried = 0;
      this.#startEngine();
    }
    ++this.#layoutsTried;

    const serializedPairs = this.wasmNesting.getPairs(this.#chunkSize);
    const pairs = serializedPairs.map((pair) => pair.buffer as ArrayBuffer);
    //console.log(pairs.map(p => p.byteLength));
    if (pairs.length === 0) {
      // The layout before this one left every no-fit polygon this one needs,
      // as often happens with identical parts. All that remains is to place the
      // parts. A worker does that too, so timers and messages still get their
      // turn between layouts, however quick these are.
      this.#onPair([], displayCallback);
      return;
    }
    this.#paralele.start(
      pairs,
      (generatedNfp: ArrayBuffer[]) =>
        this.#onPair(generatedNfp, displayCallback),
      this.#onError,
      this.#onSpawn,
    );
  }

  #onError(error: ErrorEvent) {
    console.log(error);
  }

  #onPair(generatedNfp: ArrayBuffer[], displayCallback: DisplayCallback): void {
    const placementData = this.wasmNesting.getPlacementData(generatedNfp);

    this.#paralele.start(
      [placementData.buffer as ArrayBuffer],
      (placements: ArrayBuffer[]) =>
        this.#onPlacement(placements, displayCallback),
      this.#onError,
    );
  }

  #onPlacement(
    placements: ArrayBuffer[],
    displayCallback: DisplayCallback,
  ): void {
    if (placements.length === 0) {
      return;
    }

    if (this.#isWorking) {
      if (this.#judge) {
        // Before the engine ranks the layout and breeds from it.
        judgePlacements(placements, this.#angleSplit, this.#judge);
      }
      const placementWrapper = this.wasmNesting.getPlacementResult(placements);

      // The engine has a result when the layout is its best since it last
      // started over, which may not be the best of the whole search.
      const score = placementWrapper.placementsData[0];
      if (placementWrapper.hasResult && score < this.#bestScore) {
        this.#bestScore = score;
        displayCallback(placementWrapper);
      }
      this.#launchWorkers(displayCallback);
    }
  }
}
