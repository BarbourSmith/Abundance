<!-- readme-only -->
# Abundance®

[![Deploy to GitHub Pages](https://github.com/BarbourSmith/Abundance/actions/workflows/Actions.yaml/badge.svg)](https://github.com/BarbourSmith/Abundance/actions/workflows/Actions.yaml)
[![Puppeteer Tests](https://github.com/BarbourSmith/Abundance/actions/workflows/test.yaml/badge.svg)](https://github.com/BarbourSmith/Abundance/actions/workflows/test.yaml)

<!-- /readme-only -->

<h2 align="center">An Open Source tool for Open Source projects</h2>

<!-- guide-only
<table class="feature-row">
  <tr>
    <td align="center" width="33%"><a class="feature-project" href="https://abundance.maslowcnc.com/run/MaslowCreate/Intro_Seat" target="_blank" rel="noopener"><video src="/videos/runmode_small.mp4" autoplay muted loop playsinline preload="metadata"></video></a><br /><a href="#run-mode">Share parameterized projects</a></td>
    <td align="center" width="33%"><a class="feature-project" href="https://abundance.maslowcnc.com/MaslowCreate/ai_testing" target="_blank" rel="noopener"><video src="/videos/ai_small.mp4" autoplay muted loop playsinline preload="metadata"></video></a><br /><a href="#working-with-an-ai-agent">AI agent integration</a></td>
    <td align="center" width="33%"><a class="feature-project" href="https://abundance.maslowcnc.com/run/MaslowCreate/Intro_Seat" target="_blank" rel="noopener"><video src="/videos/gcode_small.mp4" autoplay muted loop playsinline preload="metadata"></video></a><br /><a href="#gcode">Integrated CAM</a></td>
  </tr>
</table>
-->

<div align="center">Abundance® is a free-to-use free-to-share CAD tool where you own your projects.</div>
<br />
<!-- readme-only -->

🌐 **Live Application:** [abundance.maslowcnc.com](https://abundance.maslowcnc.com/)

<!-- /readme-only -->

<details>
<summary>Contents</summary>

- [Getting Started](#getting-started)
  - [Login with GitHub](#login-with-github)
  - [Projects Screen](#projects-screen)
- [Create Mode - Making Your First Project](#create-mode---making-your-first-project)
  - [Layout of the program](#layout-of-the-program)
  - [Flow](#flow)
  - [Atom Menu](#atom-menu)
  - [Connectors](#connectors)
- [3D Viewer](#3d-viewer)
  - [Output](#output)
- [Onwards to a simple box!](#onwards-to-a-simple-box)
  - [Boolean Operations](#boolean-operations)
  - [Move](#move)
  - [Inputs and Equations](#inputs-and-equations)
  - [Github Molecules](#github-molecules)
  - [Exports](#exports)
- [Run Mode](#run-mode)
- [Working with an AI Agent](#working-with-an-ai-agent)
- [Atoms Reference](#shapes)
- [Contribute](#setup-instructions)

</details>

## Getting Started

Abundance breaks with the tradition of CAD programs which inherit from drawing programs and instead inherits from logical languages like programming. This allows it to be a CAD program which can have language-like features such as importing modules, version control, and collaboration. All projects are stored as GitHub repositories, enabling seamless version control and collaborative design workflows.

### Login with GitHub

You can view other's projects, change their parameters, and export their outputs (eg: STL, gcode) without logging in.

To make your own projects log in with a GitHub account. GitHub accounts are free to create, if you already have a GitHub account you may use it or create a new one. Each project you create in Abundance will be stored as a Github Repository. You can always search for them and find them through the Abundance Platform.

<img width="754" alt="login-screen" src="https://github.com/user-attachments/assets/9393527d-3e11-483f-ac79-96a4b14de2f9">


### Projects Screen

Choose whether you want to create a new project, go into one of your existing projects, or take a look at a project that someone else created. If you own the selected project, you will be redirected to Create Mode. If the project belongs to someone else, you will be redirected to Run Mode where you can choose to fork the project to modify it or simply download it. 

<img width="1395" alt="project-screen" src="https://github.com/user-attachments/assets/ce041419-ea68-43e2-92d5-90f0e41a9841">

## Create Mode - Making Your First Project

### Layout of the program

Create Mode is the primary workspace for making new projects. It has two areas. On top is the logical flow of the design. On bottom a 3D view of your model appears.

<img width="917" alt="flow screen" src="https://github.com/user-attachments/assets/cd67b36f-d054-4aae-9c54-2a4d20f68df6" />

### Flow

A model within Abundance is composed of interconnected nodes called Atoms and Molecules, linked by connectors. An atom is a shape or an operation you can perform on a shape (ie circle or translate). A molecule can contain any number of atoms in a configuration (ie generate a table leg).

Most Atoms and molecules have inputs. Eg: the Circle atom has a diameter input. You can type in the desired diameter, or link a connector to that input, eg: from an equation or user input.

If you have a background in programming, think of Atoms as the built-in language functions and molecules as the functions you create.

### Atom Menu

To see and place the available atoms on your flow screen start by right-clicking anywhere within the flow screen area to spawn the circular atom menu. Move your cursor around to spawn the sub-menus and click on the atom you want to place.

<img width="888" alt="top_menu" src="https://github.com/user-attachments/assets/fb28f196-4f31-4f26-abd2-3c1cc59d7280">

As an example, add a rectangle atom, found in the right sub-menu. Enter a desired width and length, say 10 by 15. By default new shapes appear at the origin on the XY plane

### Connectors

Atoms can be connected by click-and-drag from the output (right) connector of one atom to the input of another atom.

<img width="791" height="470" alt="in progress connector" src="https://github.com/user-attachments/assets/8006469d-d6e7-4cf9-acdd-31fd31c980cd" />

As an example, add an extrude atom then connect from the rectangle output to the geometry input on the extrude atom. Notice, extrude also has an input for extrusion height.

## 3D Viewer

The 3D view on the bottom of the page shows the currently selected atom. Click on atoms on the page to view the geometry at that point in the project.

### Output

Link an atom to the Output on the right side of the flow to make that atom the final step in your project.

By default the output of your project will be shown in the 3D view whenever no other atom is selected and will be shown as a translucent backdrop to all other atoms.

## Onwards to a simple box!

Here we'll highlight some common functions as we design a simple box project.

### Boolean Operations

Boolean operations let existing shapes affect one another. There are three Boolean Operations in Abundance, all in the bottom right menu:

1. Difference - remove all overlaps between parts
2. Fuse - join together both parts
3. Intersect - keep only the overlapped area of the parts

To cut out the middle of our box we'll use a boolean difference.

1. Copy paste the existing rectangle and extrude. Ctrl+click to select both atoms. Ctrl+C, Ctrl+V to copy and paste them.
2. Update the dimensions of the new rectangle to be a little bit smaller than before.
3. Add a difference atom. Connect our first rectangle to "retain" and the new one to "remove"
4. Link the output of the difference atom to the Output atom on the right side of the flow panel.

### Move

Our box now has no base. To fix this we need to shift our "remove" box upwards.

Add a move atom from the bottom left menu to the canvas. Connect the smaller rectangle to it's "geometry" input. Set a small positive value on the "z" input.

Drag a connector from move's output to the "remove" input on the difference atom. Making this connection will automatically replace the prior connection to this input.

<img width="868" height="874" alt="Image" src="https://github.com/user-attachments/assets/a1b90f25-fb7e-41ed-aefb-99645dc33416" />

### Inputs and Equations

At this point we have a simple open box. However changing it's size is inconvenient since the dimensions of our two rectangles are unrelated.

Add three input atoms from the left menu. Each needs a distinct name, let's go with width, depth, height.

Additionally create a Constant atom, also from the left menu. Let's name this "WallThickness" and set it to 1.

Click on the background of the flow canvas an you can now see that the input atoms show up as adjustable numeric values in the bottom left control pane.

There are a number of ways to use these inputs.

1. Drag a connector from "width" input to the "x length" input on our first rectangle
2. Click on the first rectangle and overwrite your "y length" number with the text "height" <- capitalization needs to match the input atom's name.
3. On the smaller rectangle, overwite your "x length" value with "width - 2 * WallThickness". In addition to addition and multiplication, operations like `abs`, `sin`, `cos`, `tan`, `atan`, etc are all allowed in numeric inputs.

<img width="745" height="804" alt="Image" src="https://github.com/user-attachments/assets/234c8bec-e0f2-46db-a93c-fb50b0e8e1c5" />

Additionally update the extrude heights and the z-move in your project to ensure it's fully parameterized.

### Github Molecules

In addition to the Atoms provided by Abundance, you can import other Users public projects as Molecules. Some of these projects are objects (like our box example) and some are tools.

Add a Github Molecule atom from the top-right menu, or press **Alt**. The panel beside the 3D view then searches all public projects by name and readme description. Press Enter to search. We're going to import a project called "Fillet_SidesOnly". Once imported you'll see this project appear as another molecule in your flow panel.

<img width="477" alt="github search" src="https://github.com/user-attachments/assets/785f57a9-9fc5-45e2-8cdf-88cf3223fb1e" />


Drag a connector from the difference output to the "InputShape" input on Fillet_SidesOnly. Adjust the fillet radius as you deem fit.

If you'd prefer different fillet behavior there are many other existing fillet projects. I'd suggest looking at "selected.Fillet" as a more customizable option.

### Exports

Add an export atom from the top right menu. Drag a connection from Difference output to the "geometry" input on the export.

## Run Mode

Run mode allows anyone to view Abundance projects without logging in. This is the public face of all your non-private projects.

Open the Share menu in the top bar and choose **Run mode**. This view of your project can be shared via url.

<img width="1333" alt="run mode" src="https://github.com/user-attachments/assets/e2036acf-7233-41cb-83a9-b8af0b847dae">

The model is on the left and a panel is on the right, or under the model on a phone. The icons over the model show or hide the grid, the axes, the model's surfaces and the panel. The panel has three tabs:

- **See it** has the project's description, when it was last edited, its likes and copies, how many people worked on it, and checkboxes to show or hide its materials, tags and tagged parts in the model. If other projects use it, it also has a rating for that from 2 to 5. Point at an icon to see what it means.
- **Change it** has your "input" atoms as values anyone can change. Changing them updates the model, not your project. **Reset** puts them all back.
- **Make it** has the parts list with everything needed to make the project: what to buy, then each material to cut or print with its files to download. A cut file can also be sent to a Maslow, and a click on the picture of a sheet shows its cuts in the 3D view. Files go with the material their **Pick Parts** atom takes; any others are listed at the end. Your readme comes last. When you are signed in as the owner, it also says what is missing; visitors don't see that.

Additionally, from here other users of Abundance can choose **Make a copy** to fork your project and make deeper modifications, or **See how it's built** to look at its atoms. See the section on Collaborate below.

## Version History

Every save adds a version of your project on GitHub. To find one again easily, give it a name with **Save version** in the Project menu. Choose **Version history** from the Project menu in Create Mode to go through them.

- **View** shows the model and its atoms as they were in the version you pick. You can look inside molecules and at each atom's settings, but nothing can be changed there.
- **Compare** shows what changed between any two versions you check in the list: what was added in green, what was removed in see-through red, and what stayed the same in gray. Use the boxes below the list to hide any of the three.
- **Revert to This Version** makes an earlier version the current one. It goes on top of the others as a new version, so nothing is lost and you can always go back.

Changes you haven't saved yet are waiting in the editor when you go back to it. If you revert, they're saved as a version first.

### Branches

Most projects never need them, but a branch lets you try something without touching the project everyone sees. It's a copy of the project with versions of its own, kept in the same GitHub repository. Everything about branches is in the version history, under the button beside **View** and **Compare** that names the branch you're on (usually `main`).

- **New branch** starts one from the version you're looking at, and switches to it.
- Choosing a branch from the list **switches** to it: the list shows its versions, and **Back to Editor** opens the project on it. From then on your saves go to that branch, and the editor shows its name in the top bar until you switch back. Your project's link, its thumbnail and what others see in Run Mode stay as they are on the main branch.
- **Compare** can show what a branch changed: choose "this branch with…" above the list.
- **Open Pull Request** (or "Pull request into main" in the branch list) opens **Collaborate** for the branch, where you can see its changes once more and merge them into the main one.


# Working with an AI Agent

An AI agent running on your computer, such as Claude Code, can look at and edit the project open in Abundance. It can list atoms, read errors, render images of parts, export files, change parameters, write code atoms, and wire atoms together.

1. Start the agent bridge. Claude Code starts it automatically from this repository's `.mcp.json`. See [bridge/README.md](bridge/README.md) for other setups.
2. Open your project in Abundance's editor (Create Mode) and open **Connect an AI agent**: the sparkle button beside Design and Fabricate in the top bar. Adding `#agent` to the end of the page address opens it too.
3. Paste the bridge's pairing token and turn on **Connect local AI agent**.

Once connected, the agent can change the project. Each change the agent makes is one step you can undo, labeled "AI:", and saved versions stay in the project's GitHub history. Use Chrome or Firefox, since Safari blocks this connection.


<details>
<summary>Atoms Reference</summary>

### Shapes

#### Regular Polygon

The regular polygon atom creates a regular polygon shape. Regular polygons are regularly extruded to create a 3D shape.

<img width="821" alt="polygon-example" src="https://github.com/user-attachments/assets/3d5b3fb7-34d5-49fc-b2aa-821e5df7cea4">


#### Circle

The circle atom creates a circle sketch on the XY plane. Circle shapes are commonly extruded to create cylinders.

<img width="1176" alt="circle-example" src="https://github.com/user-attachments/assets/7bdb9773-9f93-4ddf-ae6f-ef802a59259f">


#### Rectangle

The rectangle atom creates a rectangle sketch on the XY plane. Rectangles are commonly extruded to make a 3D shape.

<img width="1252" alt="rectangle-example" src="https://github.com/user-attachments/assets/528c65fc-be71-47ec-be4d-874380d92ed3">


#### Text

The text atom creates a basic sketch on the XY plane with a string of your choosing. Text is commonly extruded to make a 3D shape.

<img width="1203" alt="text-example" src="https://github.com/user-attachments/assets/8b63602f-c020-4f79-a7cd-b00fd311839d">


#### Molecule

The molecule atom can contain any number of atoms in a useful configuration. To add inputs to the molecule, place an input atom within it.

<img width="428" alt="molecule-example" src="https://github.com/user-attachments/assets/82eea26c-5383-4556-b12e-95a3d2f92fa0" />

### Interactions

#### Intersection

The intersection atom computes the area of intersection of two shapes and creates a new shape out of that area.

<img width="904" alt="intersection-example" src="https://github.com/user-attachments/assets/ce2bd3ff-f34a-452b-a270-bc104f8988a2" />


#### Difference

The difference atom subtracts one shape from another.

<img width="931" alt="difference-example" src="https://github.com/user-attachments/assets/a0a61322-8c4b-4bf7-9a73-0b26e053154f" />


#### Join 

##### Assembly

The assembly selector allows multiple shapes to be combined into one unit called an assembly. The order in which atoms are combigned matters because where shapes intersect shapes earlier in the order subtract from shapes later in the order. For example if you have a bolt which needs to create a hole in a part you should assemble first the part and then the bolt.

<img width="1162" alt="assembly-example" src="https://github.com/user-attachments/assets/49728e17-55dc-4924-a7fb-42a514ab755e">


##### Fusion

The fusion selector atom allows multiple shapes to be combined into one unit. The shapes are fused, become one and are inseparable from then on.

<img width="1126" alt="fusion-example" src="https://github.com/user-attachments/assets/8a91f7ff-55ca-4c03-ad02-dcf20ef04514">


#### Shrinkwrap

The shrinkwrap atom combines multiple sketches into a single shape as if they had been shrinkwrapped. This is useful for creating shapes that would be difficult to create in other ways.

<img width="1051" alt="shrinkwrap-example" src="https://github.com/user-attachments/assets/70ea489c-7e4b-4501-a798-14c828af3a68" />


#### Loft

<img width="940" alt="loft-example" src="https://github.com/user-attachments/assets/8ef7e0dd-38c3-42d9-bd21-db90da61d546" />

### Actions

#### Color

The color atom gives color to a 2D or 3D shape.

<img width="890" alt="color-example" src="https://github.com/user-attachments/assets/4ac141c8-b401-4cae-9b9d-84affba28ad1" />


#### Move

The move atom moves a 3D shape in 3D space or a 2D shape in 2D space.

{<img width="884" alt="move-example" src="https://github.com/user-attachments/assets/a8c1f8f7-b390-41fc-acd7-4bd7334ca6ba" />

#### Extrude

The Extrude atom takes a 2D shape and makes it 3D.

<img width="886" alt="extrude-example" src="https://github.com/user-attachments/assets/c4f949b8-e87a-4a3c-a314-ea8d70e03180" />

#### Rotate

The rotate atom rotates a shape along any of its three axis.

<img width="836" alt="rotate-example" src="https://github.com/user-attachments/assets/ae6097ad-07a4-4a14-b69b-23fda96b426b" />

#### Scale

The scale function scales a 2D or 3D shape by a specified factor. A scale factor of 1.0 keeps the original size, 2.0 doubles the size, and 0.5 halves the size. The Scale function can be used in the Code atom and works with both individual geometries and assemblies.

Example usage in Code atom:
```javascript
// Scale a shape to 150% of its original size
let scaledShape = Scale(library[inputShape], 1.5);
return scaledShape;
```

### Tags

#### README

The README atom provides notes to the next person reading the project. The text of the readme input is added to the readme page of the project (similar to this page you are reading now), and shows in Run Mode under **Make it**.

<img width="588" alt="readme-example" src="https://github.com/user-attachments/assets/5ca90c52-4341-4b96-bb9f-36dcc70ea744" />


#### Tag

The tag atom adds a tag to a part which can be later used to retrieve that part from an assembly.

<img width="986" alt="tag-example" src="https://github.com/user-attachments/assets/3b8a5270-6e7e-4a9e-9309-2902602a2ee2" />


#### Part

The Part atom puts a part on the project's parts list. Place it at the end of the part's own molecule and choose how the part is made:

- **Buy** takes a name, how many are needed, a cost and a link.
- **Cut** and **Print** take a name and a material. The part is also tagged with its material, so Extract Tag can pick it out for cutting or export. Its size is measured in the finished design.

A part is listed once for each time it appears in the final shape. For example, if you have a table leg that needs four bolts, and the final model has four table legs, the parts list will have 16 bolts. Parts that are fused together become one new part, which needs a Part atom of its own.

Only parts in the final shape are listed, and the list names any tagged part that was left out. To list one that isn't part of the design, such as a spare, a drilling jig or a flat sewing pattern, turn on **List Even If Unused** and set how many you need. It is marked as not shown in the model.

This atom used to be called Add BOM Tag. Projects that have one still work, and its item is listed under Buy.

<img width="908" alt="bom-tag-example" src="https://github.com/user-attachments/assets/094216c3-26bb-4fb2-be46-62d3b4170d49" />
<img width="1014" alt="bom-molecule-example" src="https://github.com/user-attachments/assets/4cc3a257-262f-4145-8f7d-60ac10dfc9c6" />

### Fabrication

**Fabricate**, beside **Design** on the right of the top bar, is where the parts you tagged are prepared for cutting and printing. In place of the canvas it has three columns of bars, wired together:

- **Parts**: those to **Cut** first, and those to **Print** below them, as set by their Part atoms. Parts to buy are in **Design**'s **Parts List**. The one here downloads the whole list as a PDF.
- **Layouts**: the sheets that parts are cut from. Each material starts with its own, labeled with it. One with parts of different materials says **Mixed materials** in yellow. Parts to cut with no material start unconnected, as they may differ in thickness: drag them to a layout, or set their material in Design.
- **Exports**: the files. Each printed part starts with one of its own.

The icons on an export download its file and, for G-code, send it to a Maslow. They need the layout to be computed first.

Click a bar to see it in the 3D view and its settings in the panel, such as the size of a sheet, **Compute Layout**, or the type of a file. Click it again to see the whole design.

The bars of layouts and exports use the colors of the Design canvas: light blue while one is waiting, such as for **Compute Layout**, blue while it is computing, and red if it failed. Hover over one to read what its color means. The 3D view is empty for one that isn't ready.

The **Cut** and **Print** headings stay in sight and say how many parts each has. Click one to go to it, or its arrow to fold it.

To connect a part to another layout or export, drag the connector at its right end there, or click the connector and then the bar. A part can go to several, for example to print it in two materials. Every layout has all the copies the design needs. Several printed parts can share an export. To disconnect a part, click its wire to select it and press **Delete**, as in **Design**. Delete also removes a selected layout. **+ Add sheet** adds a layout with the same settings as the last one. **+ Add export** adds a file for parts to cut that don't need a layout, such as an SVG of one part: connect parts straight to it. They are still laid flat.

Printed parts each get an export of their own. To lay several out together on the printer's bed, press **+ Add sheet** under **Print**, set the sheet to the size of the bed, and connect parts to it. Every copy the design needs is laid out. If they don't fit on one bed, each bed downloads as a file of its own. **+ Add export** there is for several parts in one file without a layout.

Parts are laid flat by themselves before they are cut. If one lies on the wrong face, such as with its pockets down, click the part and choose another under **Face Down**. Then press **Compute Layout** again.

Nothing is modeled here. To change a part, or how it is made, go back to **Design**.

#### Pick Parts

Picks every part with one material, as tagged by its Part atom.

Point at a part's checkbox to see which one it is in the 3D view, as you can in the parts list. On a touch screen, tap its name.

Each part has a checkbox. Untick the ones you don't want to cut or print now, for example to cut only the base. This doesn't change the design or the parts list, and parts you add to the design later start ticked. To make the parts in batches, add another Pick Parts for the same material and tick different parts in each.

To make one part on its own, for example to cut a ruined post again, add a Pick Parts and set **Pick By** to Name. Choose the part, and set **How Many** if you don't need every copy.

After changing which parts are picked, press **Compute Layout** again. Tick the same parts as before and their last layout comes back.

Resizing a part also calls for a new layout, as the old one could leave parts overlapping or off the sheet. Until then there are no cut files to download. In run mode, **Compute Layout** is in the material's section of **Make it**.

### Collaborate

The **Collaborate** menu, the people icon on the right of the top bar, is for working on a project with other people. A number on it says how many things are waiting for you, and the menu lists them. Its first entry opens the Collaborate page, and **Design** or **Fabricate** takes you back to the editor. **Branches and versions** opens the version history.

**If your project is a copy of someone else's**, it compares the two. Your changes are listed, colored on the atoms, and shown in the model: green for what you added, red for what is gone. Point at a change to see where it is.

- **See them** shows what the owner changed since, and your copy as it would be with it, before you take anything.
- **Get them** brings those changes into your copy. If you both changed the same thing, you choose which to keep.
- **Send my changes** offers your changes to the owner, with a note from you. On GitHub this is a pull request. Anything you save until they answer is added to it.

**If your project is open on a branch**, it compares the branch with the main one in the same way. **Open a pull request into main** proposes the branch's changes, and **Merge** then shows them once more and makes them part of the main branch, which is what others see. You stay on your branch until you switch in Version history. In a copy, **Compare with the original instead** compares the branch with the project you copied, so you can send it from there.

**If it is your own project**, it lists the changes people sent you. Open one to see what it would change, then **Accept** or **Decline** it. Accepted changes become a new version of your project, and you can go back in Version history. If nobody has sent any, you get a link to share.

Your project is saved before the page opens. The atoms can be looked at there but not changed. Click an atom, or open a molecule, to see its shape. **Back to the comparison** returns the model to the colored one.

### Inputs

#### Input

The input atom lets you define which variables are inputs to your program. They function similar to constants, however when you share your project, the person on the other end will have the ability to change the values of the inputs. Inputs placed within a molecule will add inputs to that molecule up one level.

<img width="377" alt="inputs-example" src="https://github.com/user-attachments/assets/13d6bd15-8a2f-447d-8a2c-08ae5c250fd4" />
<img width="426" alt="inputs-molecule-example" src="https://github.com/user-attachments/assets/af7c01bd-1719-42bb-b166-4f6e3bb59fb6" />


#### Code

The code atom allows you to enter arbitrary replicad code. For all available methods see [replicad.xyz](https://replicad.xyz)

<img width="1008" alt="code-example-1" src="https://github.com/user-attachments/assets/0617fda4-9adf-4a73-abba-7cd6cbb764f3" />
<img width="1001" alt="code-example-2" src="https://github.com/user-attachments/assets/8bf72007-5dfa-4529-8848-eac2cc022c65" />


#### Constant

The constant atom defines a constant number that can be used to control multiple inputs.

<img width="818" alt="constant-example" src="https://github.com/user-attachments/assets/2fa19ffb-198b-4046-96c1-cb850735b815" />


#### Equation

The equation atom lets you perform math operations on numbers produced by constants and inputs. The equation atom uses the [mathjs library](https://mathjs.org/) to evaluate mathematical expressions.

<img width="872" alt="equation-example" src="https://github.com/user-attachments/assets/82a8915c-4085-42c9-915d-1f1b217bb34b" />

##### Supported Math Functions

The equation atom supports a wide range of mathematical operations:

**Basic Arithmetic Operators:**
- `+` (addition), `-` (subtraction), `*` (multiplication), `/` (division)
- `%` (modulo), `^` (power/exponentiation)

**Mathematical Constants:**
- `pi` or `PI` - π (3.14159...)
- `e` or `E` - Euler's number (~2.718)
- `tau` - Circle constant (2π)
- `Infinity` - Positive infinity
- `NaN` - Not a Number

**Arithmetic Functions:**
- `sqrt(x)` - Square root
- `pow(x, y)` - Power (x raised to y)
- `abs(x)` - Absolute value
- `ceil(x)` - Round up to nearest integer
- `floor(x)` - Round down to nearest integer
- `round(x)` - Round to nearest integer
- `exp(x)` - Exponential (e^x)
- `log(x)` - Natural logarithm
- `log10(x)` - Base-10 logarithm
- `log2(x)` - Base-2 logarithm
- `sign(x)` - Sign of a number (-1, 0, or 1)
- `cube(x)` - Cube of a number
- `square(x)` - Square of a number
- `cbrt(x)` - Cube root

**Trigonometric Functions:**
- `sin(x)`, `cos(x)`, `tan(x)` - Basic trig functions (x in radians)
- `asin(x)`, `acos(x)`, `atan(x)` - Inverse trig functions
- `atan2(y, x)` - Two-argument arctangent
- `sinh(x)`, `cosh(x)`, `tanh(x)` - Hyperbolic functions

**Statistical Functions:**
- `min(a, b, ...)` - Minimum value
- `max(a, b, ...)` - Maximum value
- `mean(a, b, ...)` - Average value
- `median(a, b, ...)` - Median value
- `sum(a, b, ...)` - Sum of values
- `std(a, b, ...)` - Standard deviation

**Comparison Operators:**
- `<`, `<=`, `>`, `>=` - Comparison
- `==`, `!=` - Equality

**Logical Operators:**
- `&&` (and), `||` (or), `!` (not)

**Example Equations:**
```
x + y                    // Add two inputs
2 * pi * r              // Calculate circumference
sqrt(x^2 + y^2)         // Distance formula
sin(angle * pi / 180)   // Convert degrees to radians and calculate sine
max(width, height)      // Get maximum of two values
```

Variables in equations automatically become inputs to the atom. For example, if you enter `x + y`, two inputs named `x` and `y` will be created automatically.


### Import/Export

#### Gcode

The Gcode atom generates Maslow CNC gcode from input geometry. It can process both single parts and assemblies, automatically extracting and sorting parts in the specified direction. The atom provides configuration options for tool size, number of passes, cutting speed, and cut-through depth. Once generated, the gcode can be downloaded using the built-in download button.

For assemblies, the Gcode atom extracts individual parts, sorts them based on the selected direction (Left, Right, Top, or Bottom) using bounding boxes, and generates sequential gcode for each part. It also ensures that interior parts are cut before their containing exterior parts to prevent collision issues.

<img width="974" height="450" alt="Screenshot 2025-12-29 at 11 27 56 AM" src="https://github.com/user-attachments/assets/4ba69c96-1a9a-46e3-8a52-975e958d956a" />


#### Import

The Import atom allows you to upload a STL, SVG, or STEP file. Complex models might take a long time to compute. 

<img width="986" alt="import-example" src="https://github.com/user-attachments/assets/76bef001-d2a9-4e79-83c4-3f83bec8e2f4" />

#### Export

The export atom tags a part for export. An Export atom lets you download the selected part in a file format of your choosing and makes that part available for download in Run Mode.

<img width="997" alt="export-example" src="https://github.com/user-attachments/assets/2107d6cd-2812-4131-9f37-df52173e0716" />

#### GitHub Molecule

The GitHub atom type is not directly available. By clicking on the GitHub tab when placing a new Atom, you can search for and add any other Abundance project to your project as a molecule.

<img width="1298" alt="github-example" src="https://github.com/user-attachments/assets/bb63bb29-4a9c-4b79-85bb-f2b32c00fa2d" />

### Output

The output atom cannot be directly placed; however, each molecule has one output that can't be deleted. Connect a shape to the output of a molecule to make that shape available one level up. The output of the top-level molecule is the output of the project.

<img width="241" alt="output-example" src="https://github.com/user-attachments/assets/946feb6f-9ebe-4c47-958f-8a5407afe9ba" />

</details>

<details>

<summary>Development & Contributions</summary>

How to contribute to the Abundance project.

## Setup Instructions

### Prerequisites

- Node.js 20.x or higher
- npm (comes with Node.js)
- Git

### Clone and Install

1. **Clone the repository:**

   ```bash
   git clone https://github.com/BarbourSmith/Abundance.git
   cd Abundance
   ```

2. **Install dependencies:**

   ```bash
   npm install
   ```

3. **Start the development server:**

   ```bash
   npm start
   ```

   The application will be available at [http://localhost:4444](http://localhost:4444)

   There is nothing to configure when switching between local development and a production build. Vite loads `.env` in every mode, adds `.env.development` for the dev server (`npm start`), and adds `.env.production` for builds (`npm run build`).

## Available Scripts

- **`npm start`** - Start the Vite development server on port 4444
- **`npm run build`** - Build the production bundle to `dist/` folder
- **`npm run serve`** - Preview the production build locally
- **`npm run unit`** - Run unit tests with Vitest in a visible browser window (see [Unit Tests](#unit-tests) for the headless command)
- **`npm test`** - Run end-to-end Puppeteer tests (needs `npm start`)
- **`npm run test:metrics`** - Measure load performance with Puppeteer
- **`npm run coverage`** - Generate test coverage report
- **`npm run lint`** - Lint the TypeScript sources with ESLint
- **`npm run test:bridge`** - Test the local AI agent bridge
- **`npm run test:bridge:e2e`** - Drive a live project through the agent bridge (needs `npm start`)
- **`npm run bridge:token`** - Print the pairing token for the AI agent bridge
- **`npm run agent:library`** - Rebuild the molecule library the AI agent bridge searches

## Testing

### Unit Tests

Unit tests use Vitest and run in a real Chromium browser, because the OpenCascade WebAssembly module does not load in Node. Run them headless, for all tests or for the files you name:

```bash
# Install the Playwright browser (first time only)
npx playwright install chromium

npx vitest run --config=vitest.headless.config.ts
npx vitest run --config=vitest.headless.config.ts tests/shapes.test.js
```

`npm run unit` runs the same tests in a visible browser window.

Many tests already fail on `main`, and a run of the whole suite often crashes the browser partway through. Run the files related to your change, and compare their failures before and after it instead of expecting a green run.

Tests cover:
- Geometry operations (shapes, extrude, interactions)
- CAD functions (rotation, translation, boolean operations)
- Code execution and validation
- BOM (Bill of Materials) functionality

### End-to-End Tests

E2E tests use Puppeteer to test the complete application:

```bash
# Install Puppeteer's browser (first time only)
npx puppeteer install

# Run E2E tests
npm test
```

**Note:** The development server must be running before executing E2E tests.

## Building

Build the production bundle:

```bash
npm run build
```

This creates an optimized production build in the `dist/` directory. The build process:
- Bundles all assets and code
- Minifies JavaScript and CSS
- Copies `index.html` to `404.html` for GitHub Pages SPA routing

## Deployment

The application is automatically deployed to GitHub Pages when changes are pushed to the `main` branch via GitHub Actions (`.github/workflows/Actions.yaml`).

To redeploy without a new commit, run the **Deploy static content to Pages** workflow from the repository's Actions tab.

The live application is available at: [https://abundance.maslowcnc.com](https://abundance.maslowcnc.com)

## Troubleshooting

### Build Issues

**Problem:** Build fails with dependency errors
```bash
npm install
```

**Problem:** `vitest: not found` or missing binaries
```bash
# Clean install
rm -rf node_modules package-lock.json
npm install
```

### Testing Issues

**Problem:** Puppeteer/Playwright browser not found
```bash
npx puppeteer install             # end-to-end tests
npx playwright install chromium   # unit tests
```

**Problem:** E2E tests fail to connect
- Ensure the development server is running (`npm start`)
- Check that port 4444 is not in use by another application

### Development Server Issues

**Problem:** Port 4444 already in use
```bash
# Kill the process using port 4444
lsof -ti:4444 | xargs kill -9
```

**Problem:** OAuth login not working locally
- Verify `.env.development` has correct local development settings
- Ensure `VITE_REDIRECT_URI` matches your local URL

### Common Warnings

These warnings are expected and do not affect functionality:
- `rimraf` deprecation warnings
- `react-three-fiber` deprecation (replaced by `@react-three/fiber`)
- 4 npm audit vulnerabilities (peer dependency related)

## Technology Stack

- **Frontend Framework:** React 18.2.0
- **Build Tool:** Vite 5.1.6
- **3D CAD Engine:** replicad 1.2.0 (OpenCascade-based)
- **3D Rendering:** Three.js 0.161.0 with @react-three/fiber
- **Authentication:** GitHub OAuth
- **Testing:** Vitest (unit tests) & Puppeteer (E2E tests)
- **Deployment:** GitHub Pages


We welcome contributions! Here's how you can help:

1. **Fork the repository**
2. **Create a feature branch:** `git checkout -b feature/amazing-feature`
3. **Make your changes**
4. **Run tests:** `npx vitest run --config=vitest.headless.config.ts <files>` for the unit tests related to your change, and `npm test` with `npm start` running
5. **Build the project:** `npm run build`
6. **Commit your changes:** `git commit -m 'Add amazing feature'`
7. **Push to the branch:** `git push origin feature/amazing-feature`
8. **Open a Pull Request**


### Code Style

- Follow existing code patterns
- Add tests for new features
- Update documentation as needed
- Ensure all tests pass before submitting PR

## Support

- **Issues:** [GitHub Issues](https://github.com/BarbourSmith/Abundance/issues)
- **Website:** [abundance.maslowcnc.com](https://abundance.maslowcnc.com)
- **Documentation:** See this README and in-app help

## License

Abundance is licensed under the GNU General Public License v3.0 or later. See [LICENSE](LICENSE).

---

</details>

**Built with ❤️ by the Maslow CNC community** 
