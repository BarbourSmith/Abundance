/**
 * What the Getting started tab offers (GettingStartedShowcase.jsx): things to
 * start with, and videos.
 */
import { tutorials } from "../tutorial/TutorialSteps";
import { TUTORIAL_THUMBNAILS } from "./gettingStartedThumbnails.js";
import { GUIDE_CLIPS } from "./guideClips.js";

const clip = (section) => GUIDE_CLIPS.find((c) => c.section === section);

export const AI_AGENT_START = {
  label: "Build with an AI agent",
  detail: "From a sketch to a model",
  about:
    "Show an AI agent a sketch or describe your idea, and it builds the design in your project.",
  action: "See how to connect",
  clip: clip("working-with-an-ai-agent"),
  url: "/user-guide#working-with-an-ai-agent",
};

/** `projectName` is the project a tutorial runs in, if not its label. */
export const TUTORIALS = [
  {
    label: "Canvas Basics",
    value: "canvasBasics",
    about: "Find your way around the canvas, the 3D view and the panels.",
  },
  {
    label: "Abundance Basics",
    value: "gettingStarted",
    about: "Place your first atoms and turn a flat shape into a part.",
    clip: clip("run-mode"),
  },
  {
    label: "Input Atoms",
    value: "inputsSteps",
    about: "Make sizes that anyone can change.",
  },
  {
    label: "Assemblies",
    value: "assemblySteps",
    about: "Put several parts together.",
  },
  {
    label: "Molecules",
    value: "Molecules",
    about: "Group atoms into one piece you can reuse.",
  },
  {
    label: "GitHub Molecules",
    value: "GitHubMolecule",
    projectName: "GitHubMolecule",
    about: "Use someone else's design in your own.",
  },
].map((tutorial) => ({
  ...tutorial,
  detail: `Tutorial, ${tutorials[tutorial.value].length} steps`,
  action: "Start tutorial",
  thumbnail: TUTORIAL_THUMBNAILS[tutorial.value],
  // They run in the editor, which needs a larger screen
  desktopOnly: true,
}));

// YouTube video ids; the first is shown larger
export const VIDEOS = [
  ["Introduction to Abundance", "k4pZ8ex20sM"],
  ["Tags and Extract Tag", "AwGbaCevFKc"],
  ["Assemblies and fusions", "WU1Ou8ps9Bs"],
  ["GitHub molecules", "HSGGM8ijP5I"],
  ["Inputs", "exlEQ5dIfHI"],
  ["An extruded ellipse with the Code atom", "z9ti5OeI9TM"],
  ["Make a custom sign from an SVG", "9R-l8GRrO2c"],
].map(([label, id]) => ({
  label,
  url: `https://www.youtube.com/watch?v=${id}`,
  thumbnail: `https://img.youtube.com/vi/${id}/hqdefault.jpg`,
}));
