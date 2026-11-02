ComfyUI-ImageSequencer

A lightweight image sequence processing engine for ComfyUI. Scans a folder, sorts images naturally, and loads them one by one. Supports graceful stop with progress persistence, so you can resume from where you left off.



Features

Scan a directory, natural sort, load images one by one



4 outputs: IMAGE / MASK / FILENAME / TOTAL



5 widgets: directory / index / sort\_order / file\_types / include\_subdirs



Four-row DOM panel: status bar, directory row, navigation row, thumbnail row



localStorage snapshot: graceful stop + resume on next open



Continue / Restart buttons for recovery



MASK follows ComfyUI official LoadImage spec (alpha channel, or 64x64 zero tensor if absent)



TOTAL output can connect directly to Batch Image Timer



Installation

Clone or copy this folder into ComfyUI/custom\_nodes/



Restart ComfyUI



Find the node under image/sequencer → Image Sequencer (folder)



No extra dependencies beyond ComfyUI's own (PIL, numpy, torch).



Usage

Drag the node onto the canvas



Click Browse to pick a folder, or type the path into the directory widget



Use Prev / Next to navigate without queuing



Click Queue all to start



Click Stop to gracefully stop after the current image finishes



Screenshots

Node layout:



https://assets/node\_preview.png



Panel detail:



https://assets/panel\_preview.png



Replace these images with actual screenshots once V1 is verified.



Example Workflows

Sample workflows are in the workflows/ folder. To use:



Download the .json file



In ComfyUI, Workflow → Open and select the file



Available examples:



workflows/basic\_example.json — minimal setup: Image Sequencer → Save Image



Outputs

Name	Type	Description

IMAGE	IMAGE	Current image tensor

MASK	MASK	Alpha channel (or 64x64 zero tensor if no alpha)

FILENAME	STRING	Current filename (with extension, no path)

TOTAL	INT	Total image count in the folder

Widgets

Name	Type	Default	Description

directory	STRING	""	Folder path. Can be typed or set via Browse

index	INT	0	Current index. Modified by Prev/Next

sort\_order	COMBO	natural	natural / mtime / name / size

file\_types	COMBO	all	all / png / jpg / webp / bmp / gif / tiff

include\_subdirs	BOOLEAN	False	Whether to recurse into subdirectories

Architecture

See docs/ARCHITECTURE.md for full contract details.



License

See LICENSE.

