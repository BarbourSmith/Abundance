import React, {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { useAppState } from "../../contexts/index.js";
import { useMeasuredParts } from "../../hooks/useMeasuredParts.js";
import { useViewExpanded } from "../../hooks/useViewExpanded.js";
import {
  formatSize,
  isSamePart,
  madeByOf,
  partsByMadeBy,
} from "../../js/BOM.js";
import { flowCanvasPane, TOP_BAR_HEIGHT } from "../../js/editorLayout.js";
import GlobalVariables from "../../js/globalvariables.js";
import { clearHighlight, highlightPart } from "../../js/partHighlight.js";
import { GCODE } from "../../molecules/fabrication.js";
import Atom, { AlertType } from "../../prototypes/atom.js";
import { Status } from "../../prototypes/observableEntity.js";
import { FileActions } from "./FileRow.jsx";
import HighlightRow from "./HighlightRow.jsx";
import "../../styles/FabricateFlow.css";

const FAILED = [Status.ERROR, Status.UPSTREAM_ERROR];

const partKey = (part) => `${part.BOMitemName}|${part.material ?? ""}`;

/** Names the wire from a part to what picks it. */
const wireKey = (part, pick) => `${partKey(part)}|${pick.uniqueID}`;

/** Redraws when an atom of Fabricate changes, or its parts are moved. */
function useFabrication(fabrication) {
  const [, update] = useReducer((n) => n + 1, 0);
  const id = useRef(`fabricate-${GlobalVariables.generateUniqueID()}`).current;
  useEffect(() => fabrication?.onChanged(update), [fabrication]);
  const atoms = fabrication?.nodesOnTheScreen ?? [];
  useEffect(() => {
    atoms.forEach((atom) => atom.subscribe(update, id, false));
    return () =>
      atoms.forEach((atom) => {
        if (atom.subscribers[id]) atom.unsubscribe(id);
      });
  }, [atoms.map((atom) => atom.uniqueID).join()]);
  // How far a layout has come isn't announced
  const isComputing = atoms.some((atom) => atom.computing);
  useEffect(() => {
    if (!isComputing) return undefined;
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [isComputing]);
  return update;
}

/**
 * How an atom is doing, in the colors of the Design canvas. One that is ready
 * has none, unless it has a warning: its connectors have the canvas's default.
 */
function colorOf(atom, { isReady, isEmpty }) {
  if (isEmpty) return Atom.statusAsColor(Status.DISABLED);
  if (atom.computing) return Atom.statusAsColor(Status.PROCESSING);
  if (FAILED.includes(atom.status)) return Atom.statusAsColor(atom.status);
  if (!isReady) return Atom.statusAsColor(Status.WAITING);
  return atom.alert?.type === AlertType.WARNING ? Atom.WARNING_COLOR : null;
}

/** What a layout's bar says: its sheet's size, and how the layout is doing. */
function layoutState(layout, isEmpty, material, units) {
  const sides = ["Sheet Width", "Sheet Height"].map((name) =>
    layout.findIOValue(name),
  );
  const count = layout.getPlacements()?.length ?? 0;
  const isReady = layout.status === Status.READY;
  const say = () => {
    if (isEmpty) return "no parts";
    if (layout.computing) return "";
    if (FAILED.includes(layout.status)) return "failed";
    if (isReady) return "";
    return layout.needsLayout() ? "not computed" : "getting ready";
  };
  const info = () => {
    if (layout.computing)
      return `laying out ${Math.round((layout.progress || 0) * 100)}%`;
    const sheets =
      isReady && !isEmpty && `${count} ${count === 1 ? "sheet" : "sheets"}`;
    return [material, sheets].filter(Boolean).join(", ");
  };
  return {
    name: `${sides.join(" × ")} ${units}`,
    info: info(),
    state: say(),
    color: colorOf(layout, { isReady, isEmpty }),
    // The panel says what it is
    warning: (!isEmpty && layout.alert?.message) || "",
  };
}

const wirePath = ([x1, y1], [x2, y2]) => {
  const bend = Math.max(20, Math.min(120, Math.abs(x2 - x1) / 2));
  return `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
};

const bySpot = (row, span = 1) => ({ gridRow: `${row} / span ${span}` });

/**
 * Fabricate, in place of the flow canvas: a column of the parts to cut and to
 * print, one of the layouts of those to cut, and one of the files. Each is a
 * bar, wired to what is made of it. A click on one shows it in the 3D view and
 * its settings in the panel. Another click shows the whole model again.
 * @prop {object} project
 * @prop {{width: number, height: number}} windowSize
 * @prop {number} dockHeight - From panelDockHeight
 * @prop {number} panelWidth - What the editor's panel takes
 * @prop {(menu: string) => void} setExpandedMenu
 * @prop {function} [setUserNotification] - (message, type, duration)
 */
export default function FabricateFlow({
  project,
  windowSize,
  dockHeight = 0,
  panelWidth = 0,
  setExpandedMenu,
  setUserNotification,
}) {
  const { fabrication } = project;
  const { setActiveAtom } = useAppState();
  const update = useFabrication(fabrication);
  useMeasuredParts(project, true, update);
  const viewExpanded = useViewExpanded();
  const root = useRef(null);
  const scroller = useRef(null);
  const [folded, setFolded] = useState([]); // names of sections
  const [wires, setWires] = useState([]);
  // The part being connected, and where the pointer is while dragging it
  const [held, setHeld] = useState(null);
  const [pointer, setPointer] = useState(null);
  // The wire that is selected, for the Delete key: a key from wireKey
  const [selectedWire, setSelectedWire] = useState(null);
  const drag = useRef(null);
  const wasDragged = useRef(false);

  const groups = partsByMadeBy(project.partsList());
  const partsTo = (madeBy) =>
    groups.find((group) => group.madeBy === madeBy)?.items ?? [];
  const sheets = fabrication?.sheets() ?? [];
  const names = fabrication?.sheetNames() ?? [];
  const loose = (fabrication?.looseFiles() ?? []).filter(
    (place) =>
      fabrication.madeByOn(place) === "Cut" ||
      // One the user added, which has had no parts
      (place.pick?.material === null && !place.pick.added.length) ||
      project.partsList().some((part) => place.pick?.picks(part)),
  );
  const places = [...sheets, ...loose];
  const isPrintPlace = (place) => fabrication.madeByOn(place) === "Print";
  const cutSheets = sheets.filter((sheet) => !isPrintPlace(sheet));
  const printSheets = sheets.filter(isPrintPlace);
  const placesOf = (part) => places.filter(({ pick }) => pick?.picks(part));
  // A part can be in several. This is the one it is drawn beside: a layout for
  // one to cut, and a file for one to print.
  const placeOf = (part) => {
    const its = placesOf(part);
    const main = madeByOf(part) === "Print" && its.find(({ file }) => file);
    const at = places.indexOf(main || its[0]);
    return at < 0 ? places.length : at;
  };
  // In the order of their layouts or files, so that fewer wires cross
  const inOrder = (parts) => [...parts].sort((a, b) => placeOf(a) - placeOf(b));
  const cut = inOrder(partsTo("Cut"));
  // Few of these are laid out, so those are below the rest
  const isLaidOut = (part) => placeOf(part) < sheets.length;
  const print = inOrder(partsTo("Print")).sort(
    (a, b) => isLaidOut(a) - isLaidOut(b),
  );
  const parts = [...cut, ...print];

  // Each section has a grid. Which row of it each bar is in:
  const hasCut = cut.length > 0 || cutSheets.length > 0;
  const hasPrint = print.length > 0 || printSheets.length > 0;
  let row = 1;
  const sheetRows = new Map(); // by layout
  const addSheetRow = ({ layout, files }) => {
    sheetRows.set(layout, row);
    row += Math.max(1, files.length);
  };
  cutSheets.forEach(addSheetRow);
  const isCutFile = (place) => !!place.file && !isPrintPlace(place);
  const looseCut = loose.filter(isCutFile);
  const loosePrint = loose.filter((place) => !isCutFile(place));
  const looseRows = new Map();
  const addRows = { Cut: { sheet: row++ } };
  looseCut.forEach((place) => looseRows.set(place, [row++, 1]));
  addRows.Cut.file = looseCut.length ? row : addRows.Cut.sheet;
  row = 1 + print.filter((part) => !isLaidOut(part)).length;
  loosePrint.forEach((place) => {
    // Beside its parts, or at the end if they are drawn for another file
    const its = print
      .map((part, i) => (places[placeOf(part)] === place ? i : -1))
      .filter((i) => i >= 0);
    looseRows.set(place, its.length ? [1 + its[0], its.length] : [row++, 1]);
  });
  printSheets.forEach(addSheetRow);
  addRows.Print = { sheet: row, file: row };

  const chosen = fabrication?.nodesOnTheScreen.find((atom) => atom.selected);
  const lastChosen = useRef(null);
  const showInView = (atom) =>
    // One that isn't ready shows itself when it is
    (atom?.status === Status.READY ? atom : fabrication).sendToRender();
  const highlight = (part) =>
    highlightPart(project, (entry) => isSamePart(entry, part), {
      extra: part.extra,
    });
  const highlightChosen = () => {
    const part = parts.find((other) => fabrication.isChosenPart(other));
    if (part && !fabrication.showsLaid) highlight(part);
    else clearHighlight();
  };
  const select = (atom, part = null) => {
    setSelectedWire(null);
    fabrication.nodesOnTheScreen.forEach((other) => {
      other.selected = other === atom;
    });
    lastChosen.current = atom;
    fabrication.choosePart(part);
    setActiveAtom(atom ?? fabrication);
    if (atom || part) setExpandedMenu("params");
    showInView(atom);
    highlightChosen();
    update();
  };
  // Another kind of file is another atom, and undo can take one away
  useEffect(() => {
    if (!fabrication || chosen === lastChosen.current) return;
    if (chosen) select(chosen);
    else if (lastChosen.current) select(null);
  }, [chosen]);
  // Nothing is shown for a layout or file that isn't ready
  const isBlank = !!chosen && chosen.status !== Status.READY;
  useEffect(() => {
    if (isBlank) showInView(chosen);
  }, [isBlank]);
  // A part that was turned is shown as it will lie on the sheet
  const laid = chosen ? null : fabrication?.laidPart();
  useEffect(() => {
    if (!laid) return;
    clearHighlight();
    fabrication.sendToRender();
  }, [laid]);
  useEffect(
    () => () => {
      fabrication?.nodesOnTheScreen.forEach((atom) => {
        atom.selected = false;
      });
      fabrication?.choosePart(null);
      clearHighlight();
    },
    [fabrication],
  );

  const measure = () => {
    const grid = root.current;
    if (!grid) return;
    const origin = grid.getBoundingClientRect();
    const at = (selector, side) => {
      const box = grid.querySelector(selector)?.getBoundingClientRect();
      return (
        box && [
          Math.round(box[side] - origin.left),
          Math.round(box.top + box.height / 2 - origin.top),
        ]
      );
    };
    const found = [];
    const add = (from, to, rest = {}) => {
      if (from && to) found.push({ path: wirePath(from, to), ...rest });
    };
    const partAt = (i) => at(`[data-part="${i}"]`, "right");
    const file = (atom) => at(`[data-file="${atom.uniqueID}"]`, "left");
    const sheet = (i, side) => at(`[data-sheet="${i}"]`, side);
    sheets.forEach(({ pick, files }, i) => {
      parts.forEach((part, p) => {
        if (pick?.picks(part))
          add(partAt(p), sheet(i, "left"), { key: wireKey(part, pick) });
      });
      files.forEach((atom) => add(sheet(i, "right"), file(atom)));
    });
    loose.forEach(({ file: atom, pick }) => {
      parts.forEach((part, p) => {
        if (!pick.picks(part)) return;
        // A part to print always has a file, so its only one has to stay
        const canCut = !fabrication.hasOnlyOwnFile(part);
        add(partAt(p), file(atom), {
          key: canCut ? wireKey(part, pick) : undefined,
        });
      });
    });
    if (drag.current?.moved && pointer)
      add(partAt(drag.current.index), [
        pointer[0] - origin.left,
        pointer[1] - origin.top,
      ]);
    setWires((before) =>
      JSON.stringify(before) === JSON.stringify(found) ? before : found,
    );
  };
  useLayoutEffect(measure);
  const latest = useRef(measure);
  latest.current = measure;
  useEffect(() => {
    const observer = new ResizeObserver(() => latest.current());
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, [fabrication]);

  const wireOf = (key) => {
    for (const part of key ? parts : []) {
      const place = placesOf(part).find(
        ({ pick }) => wireKey(part, pick) === key,
      );
      if (place) return { part, pick: place.pick };
    }
    return null;
  };
  const partsIn = ({ pick }) => parts.filter((part) => pick.picks(part));
  // A part to print always has a file, so its only one would come back
  const canDelete = (place) =>
    isCutFile(place) ||
    !partsIn(place).some((part) => fabrication.hasOnlyOwnFile(part));
  // As on the flow canvas: what is selected goes with Delete or Backspace
  const deleteSelected = () => {
    const sheet = sheets.find(({ layout }) => layout === chosen);
    const place = loose.find(({ file }) => file === chosen);
    const wire = wireOf(selectedWire);
    if (wire) fabrication.disconnectPart(wire.part, wire.pick);
    else if (place && canDelete(place)) fabrication.deleteExport(place);
    else if (sheet && !chosen.computing) fabrication.deleteSheet(sheet);
    else return false;
    setSelectedWire(null);
    return true;
  };
  const onDelete = useRef(deleteSelected);
  onDelete.current = deleteSelected;
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      // Not while something else has the focus, such as the panel
      const isHere =
        e.target === document.body || e.target.closest?.(".fab-scroll");
      if (!isHere || GlobalVariables.readOnlyReason) return;
      if (onDelete.current()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fabrication]);

  // The flow canvas has a shortcut of its own, for when it has the focus
  useEffect(() => {
    const onKey = async (e) => {
      if (e.key !== "z" || !(e.metaKey || e.ctrlKey)) return;
      if (e.target.closest?.("input, textarea, canvas, [contenteditable]"))
        return;
      e.preventDefault();
      const command = await fabrication?.undo();
      setUserNotification?.(
        command ? `Undone: ${command.description}` : "No action to undo",
        "notice",
        3000,
      );
      update();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fabrication]);

  if (!fabrication) return null;

  const heldPart = parts.find((part) => partKey(part) === held);
  const isToPrint = (part) => print.includes(part);
  const canPut = (part, place) =>
    !!part &&
    !!place?.pick &&
    !place.pick.picks(part) &&
    isToPrint(part) === isPrintPlace(place);
  const connect = (part, pick) => {
    fabrication.connectPart(part, pick);
    setHeld(null);
  };
  const canAddFile = (part, madeBy) =>
    !!part && isToPrint(part) === (madeBy === "Print");
  const addExport = async (madeBy, part) => {
    setHeld(null);
    select(await fabrication.addExport(madeBy, part));
  };
  const elementAt = (e, selector) =>
    document.elementFromPoint(e.clientX, e.clientY)?.closest?.(selector);
  const dropAt = (e) => {
    const over = elementAt(e, "[data-place]");
    return over && root.current.contains(over)
      ? places[over.dataset.place]
      : null;
  };
  const portEvents = (part, index) => ({
    onPointerDown: (e) => {
      if (e.button) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { index, x: e.clientX, y: e.clientY, moved: false };
      wasDragged.current = false;
    },
    onPointerMove: (e) => {
      const start = drag.current;
      if (!start) return;
      if (
        !start.moved &&
        Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5
      )
        return;
      start.moved = true;
      setHeld(partKey(part));
      setPointer([e.clientX, e.clientY]);
    },
    onPointerUp: (e) => {
      wasDragged.current = !!drag.current?.moved;
      drag.current = null;
      if (!wasDragged.current) return; // a click, which holds the part
      const place = dropAt(e);
      if (canPut(part, place)) connect(part, place.pick);
      else {
        const madeBy = elementAt(e, "[data-add-export]")?.dataset.addExport;
        if (madeBy && canAddFile(part, madeBy)) addExport(madeBy, part);
      }
      setHeld(null);
      setPointer(null);
    },
    onPointerCancel: () => {
      drag.current = null;
      setHeld(null);
      setPointer(null);
    },
    onClick: (e) => {
      // Letting go after a drag can count as a click. A key's has no detail.
      if (e.detail && wasDragged.current) return;
      setHeld(held === partKey(part) ? null : partKey(part));
    },
  });

  /** The bar of a layout or a file, which a part can be put on. */
  const bar = (
    atom,
    place,
    { name, label, info, state, color, warning, isMixed },
  ) => {
    // Parts go to a sheet by its layout, not by the file after it
    const takesParts = atom === (place.layout ?? place.file);
    const isTarget = takesParts && canPut(heldPart, place);
    return {
      className: [
        "fab-bar",
        chosen === atom && "is-shown",
        color && "has-status",
        isMixed && "is-mixed",
        isTarget && "is-target",
      ]
        .filter(Boolean)
        .join(" "),
      "data-place": takesParts ? places.indexOf(place) : undefined,
      style: color ? { "--fab-status": color } : {},
      children: (
        <button
          type="button"
          className="fab-bar-main"
          aria-label={
            isTarget ? `Put ${heldPart.BOMitemName} on ${label}` : label
          }
          aria-pressed={chosen === atom}
          aria-description={[name, info, state].filter(Boolean).join(", ")}
          title={warning || undefined}
          onClick={() =>
            isTarget
              ? connect(heldPart, place.pick)
              : select(chosen === atom ? null : atom)
          }
        >
          <span className="fab-bar-name">{name}</span>
          <span className="fab-bar-info">{info}</span>
          {state && <span className="fab-bar-info fab-bar-state">{state}</span>}
        </button>
      ),
    };
  };

  const fileBar = (file, place, [at, span]) => {
    const type = fabrication.fileType(file);
    const others = place.file
      ? parts.filter((part) => place.pick.picks(part)).length - 1
      : 0;
    const name = file.findIOValue("Part Name") || file.partName || "Parts";
    const isReady =
      file.status === Status.READY && (type !== GCODE || file.gcodeGenerated);
    const hasFailed = FAILED.includes(file.status);
    const isEmpty = others < 0;
    const { children, style, ...rest } = bar(file, place, {
      name: others > 0 && place.file ? `${name} + ${others} more` : name,
      label: `Export ${name}`,
      info: type,
      state: isEmpty
        ? "no parts"
        : hasFailed
          ? "failed"
          : isReady
            ? ""
            : "not ready",
      color: colorOf(file, { isReady, isEmpty }),
      warning: !isEmpty && hasFailed && "The file couldn’t be made.",
    });
    return (
      <div
        key={file.uniqueID}
        {...rest}
        data-file={file.uniqueID}
        style={{ ...style, gridColumn: 3, ...bySpot(at, span) }}
      >
        {children}
        <FileActions
          config={{
            ...file.wholeFileRow(),
            disabled: !isReady || isEmpty,
            disabledTitle: isEmpty
              ? "Connect parts to get this file"
              : hasFailed
                ? "The file couldn’t be made."
                : place.layout?.needsLayout()
                  ? "Compute its layout to get this file"
                  : "The file isn’t ready yet",
          }}
        />
        {place.file && canDelete(place) && (
          <button
            type="button"
            className="fab-delete"
            aria-label={`Delete export ${name}`}
            title="Delete this export"
            onClick={() => fabrication.deleteExport(place)}
          >
            ×
          </button>
        )}
      </div>
    );
  };

  const partBar = (part, i, at) => {
    const isChosen = fabrication.isChosenPart(part);
    const isPlaced = placeOf(part) < places.length;
    const { BOMitemName: name } = part;
    return (
      <HighlightRow
        key={`${partKey(part)} ${i}`}
        className={`fab-bar${isChosen ? " is-shown" : ""}`}
        style={{ gridColumn: 1, ...bySpot(at) }}
        data-part={i}
        // Over a layout, a part of the model would be in the wrong place
        onHighlight={(on) => {
          if (on && !chosen && !fabrication.showsLaid) highlight(part);
          else highlightChosen();
        }}
      >
        <button
          type="button"
          className="fab-bar-main"
          aria-pressed={isChosen}
          onClick={() => select(null, isChosen ? null : part)}
        >
          <span className="fab-bar-count">{part.numberNeeded} ×</span>
          <span className="fab-bar-name">{name}</span>
          <span className="fab-bar-info">
            {formatSize(part.size, project.unitsKey) || part.material}
          </span>
        </button>
        <button
          type="button"
          className={`fab-port${isPlaced ? "" : " is-loose"}`}
          aria-pressed={held === partKey(part)}
          aria-label={`Connect ${name} to a layout or export`}
          title="Drag to a layout or export, or click and choose one"
          {...portEvents(part, i)}
        />
      </HighlightRow>
    );
  };

  const pane = flowCanvasPane(
    windowSize,
    TOP_BAR_HEIGHT,
    dockHeight,
    panelWidth,
  );
  const units = project.unitsKey === "MM" ? "mm" : "in";
  const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
  const summary = (ownSheets, ownLoose, one) => {
    const isIn = (...statuses) =>
      ownSheets.filter(
        ({ layout, pick }) =>
          statuses.includes(layout.status) &&
          parts.some((part) => pick?.picks(part)),
      ).length;
    const failed = isIn(...FAILED);
    const waiting = isIn(Status.WAITING, Status.PROCESSING, Status.DISABLED);
    return [
      ownSheets.length && count(ownSheets.length, "layout"),
      ownLoose.length && count(ownLoose.length, one),
      waiting && `${waiting} not computed`,
      failed && `${failed} failed`,
    ];
  };
  const summaries = {
    Cut: () => summary(cutSheets, looseCut, "other export"),
    Print: () =>
      summary(
        printSheets,
        loosePrint,
        printSheets.length ? "other export" : "export",
      ),
  };
  // With only one section there is nothing to fold it for
  const canFold = hasCut && hasPrint;
  const isFolded = (name) => canFold && folded.includes(name);
  const fold = (name) => {
    // What is selected shouldn't be out of sight, or Delete would take it
    if (!isFolded(name)) select(null);
    setFolded(
      isFolded(name)
        ? folded.filter((other) => other !== name)
        : [...folded, name],
    );
  };
  const goTo = (name) => {
    if (isFolded(name)) fold(name);
    // Once it is unfolded
    requestAnimationFrame(() => {
      const section = root.current?.querySelector(`#fab-${name}`);
      if (!section) return;
      // The headings that are over it then: its own, and any before it
      const above = [...root.current.querySelectorAll(".fab-heading")].filter(
        (other) =>
          other.compareDocumentPosition(section) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
      const covered = above.reduce((sum, other) => sum + other.offsetHeight, 0);
      const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
      scroller.current.scrollTo({
        top: section.offsetTop - covered,
        behavior: isStill ? "auto" : "smooth",
      });
    });
  };
  /** A layout's bar, and those of its files. */
  const sheetBars = (sheet) => {
    const i = sheets.indexOf(sheet);

    const { layout, pick, files } = sheet;
    const isEmpty = !!pick && !parts.some((part) => pick.picks(part));
    const materials = fabrication.materialsOn(sheet);
    const isMixed = materials.length > 1;
    const state = layoutState(
      layout,
      isEmpty,
      materials.length ? names[i] : "",
      units,
    );
    const { children, style, ...rest } = bar(layout, sheet, {
      ...state,
      isMixed: isMixed && !layout.computing,
      warning: [
        isMixed &&
          `Its parts have different materials: ${materials.join(", ")}.`,
        state.warning,
      ]
        .filter(Boolean)
        .join(" "),
      label: `Layout ${names[i]}`,
    });
    return (
      <React.Fragment key={layout.uniqueID}>
        <div
          {...rest}
          data-sheet={i}
          style={{
            ...style,
            gridColumn: 2,
            ...bySpot(sheetRows.get(layout)),
          }}
        >
          {children}
          <button
            type="button"
            className="fab-delete"
            aria-label={`Delete layout ${names[i]}`}
            title="Delete this layout"
            disabled={layout.computing}
            onClick={() => fabrication.deleteSheet(sheet)}
          >
            ×
          </button>
        </div>
        {files.map((file, f) =>
          fileBar(file, sheet, [sheetRows.get(layout) + f, 1]),
        )}
      </React.Fragment>
    );
  };

  const addButtons = (madeBy) => {
    const canTake = canAddFile(heldPart, madeBy);
    return (
      <>
        <button
          type="button"
          className="fab-add"
          aria-label={`Add sheet to ${madeBy.toLowerCase()}`}
          style={{ gridColumn: 2, ...bySpot(addRows[madeBy].sheet) }}
          title={
            madeBy === "Print"
              ? "To lay parts out on the printer’s bed"
              : undefined
          }
          onClick={async () => select(await fabrication.addSheet(madeBy))}
        >
          + Add sheet
        </button>
        <button
          type="button"
          className="fab-add"
          aria-label={
            canTake ? undefined : `Add export to ${madeBy.toLowerCase()}`
          }
          data-add-export={madeBy}
          style={{ gridColumn: 3, ...bySpot(addRows[madeBy].file) }}
          title={
            madeBy === "Print"
              ? "For several parts in one file"
              : "For parts that don’t need a layout"
          }
          onClick={() => addExport(madeBy, canTake ? heldPart : undefined)}
        >
          {canTake
            ? `Put ${heldPart.BOMitemName} in an export`
            : "+ Add export"}
        </button>
      </>
    );
  };

  /** A section's heading, which stays in sight, with those of its columns. */
  const heading = (name, total) => (
    <div className="fab-heading fab-grid">
      <h3>
        {canFold && (
          <button
            type="button"
            className="fab-fold"
            aria-expanded={!isFolded(name)}
            aria-controls={`fab-${name}`}
            aria-label={`${name} parts`}
            title={isFolded(name) ? "Unfold" : "Fold"}
            onClick={() => fold(name)}
          >
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className="fab-go"
          title={`Go to ${name}`}
          onClick={() => goTo(name)}
        >
          {name} <span>({total})</span>
        </button>
      </h3>
      {isFolded(name) ? (
        <span className="fab-summary">
          {summaries[name]().filter(Boolean).join(", ")}
        </span>
      ) : (
        <>
          <h3>Layout</h3>
          <h3>Export</h3>
        </>
      )}
    </div>
  );

  return (
    <section
      className="fab-scroll"
      ref={scroller}
      aria-label="Parts, layouts and exports"
      style={{
        width: pane.width,
        marginLeft: pane.left,
        height: viewExpanded ? 0 : pane.height + 10,
      }}
      onClick={(e) => {
        // One in a window opened from a bar gets here too
        if (!e.currentTarget.contains(e.target)) return;
        if (
          !e.target.closest(".fab-bar, .fab-add, .fab-wire-hit, .fab-heading")
        ) {
          setHeld(null);
          select(null);
        }
      }}
    >
      {!parts.length && !sheets.length ? (
        <p className="fab-empty">
          Nothing to cut or print yet. In Design, end each part with a Part atom
          and choose Cut or Print.
        </p>
      ) : (
        <div
          className="fab-flow"
          ref={root}
          onKeyDown={(e) => e.key === "Escape" && setHeld(null)}
        >
          <svg className="fab-wires" aria-hidden="true">
            {wires.map(({ path, key }) => (
              <g
                key={path}
                className={key && key === selectedWire ? "is-selected" : ""}
              >
                <path d={path} />
                {wireOf(key) && (
                  // Wide, to be easy to click
                  <path
                    className="fab-wire-hit"
                    d={path}
                    onClick={() => {
                      select(null);
                      setSelectedWire(key);
                    }}
                  >
                    <title>{`Select, then press Delete to disconnect ${wireOf(key).part.BOMitemName}`}</title>
                  </path>
                )}
              </g>
            ))}
          </svg>
          {hasCut && heading("Cut", cut.length)}
          {hasCut && !isFolded("Cut") && (
            <div className="fab-grid" id="fab-Cut">
              {cut.map((part, i) => partBar(part, i, 1 + i))}
              {cutSheets.map(sheetBars)}
              {addButtons("Cut")}
              {looseCut.map((place) =>
                fileBar(place.file, place, looseRows.get(place)),
              )}
            </div>
          )}
          {hasPrint && heading("Print", print.length)}
          {hasPrint && !isFolded("Print") && (
            <div className="fab-grid" id="fab-Print">
              {print.map((part, i) => partBar(part, cut.length + i, 1 + i))}
              {loosePrint.map((place) =>
                fileBar(place.file, place, looseRows.get(place)),
              )}
              {printSheets.map(sheetBars)}
              {addButtons("Print")}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
