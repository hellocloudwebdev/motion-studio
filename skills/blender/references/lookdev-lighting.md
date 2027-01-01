# PBR look development and lighting

## Color and texture correctness
Set image color spaces by data role. Base color and emissive color are generally sRGB; roughness, metallic, normal, height and masks are Non-Color. Verify normal-map convention and tangent basis. Confirm texture size, UV map, scale and texel density. Do not treat the six built-in Motion Studio material presets as production shader graphs.

## Material construction
Start from correct base values and a known lighting environment. Layer masks into color/roughness/height/metalness rather than painting every effect into albedo. Apply object scale. Use UV mapping on deforming/export assets; box/triplanar projection only when its seams and stretching are acceptable. Use normal maps for portable microdetail; use true displacement only when silhouette/geometry demands it and budget allows.

## Lighting sequence
1. Lock camera and focal point.
2. Establish a neutral clay render and value separation.
3. Set world/background deliberately.
4. Add motivated key, then supporting fill/rim/bounce. Each source needs a visual purpose.
5. Inspect grayscale; brightest region should support intended focal hierarchy.
6. Test shadow quality, reflections, volume, contact, transparency and fireflies.
7. Compare EEVEE and Cycles where both may be used; document engine-specific differences.

## Color management
Choose view transform, look, exposure, display device, working space, output encoding and bit depth deliberately. EXR is appropriate for linear scene-referred finishing; PNG is usually display-referred after transform. Do not double-apply a view transform in FFmpeg/editorial.

## Render optimization
Tune samples based on observed noise, denoiser artifacts, shadow detail and motion. Reduce unnecessary bounces only after visual inspection. Use light groups/view layers only when downstream grade requires it. Record device and actual engine in metadata.

## Acceptance
Inspect hero material in neutral, grazing, backlit and final lighting; verify reflections, roughness response, scale, texture color spaces, transparency, shadow contact, highlight clipping and final color pipeline. Check the beauty render, not just shader node values.
