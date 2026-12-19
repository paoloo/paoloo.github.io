---
title: "How fast was GoFast? Working backwards from two frames"
date: 2026-12-18 19:46:31 -0300
author: paolo
layout: post
permalink: /2026/12/18/gofast-parallax/
categories:
  - en-US
tags:
  - ufo
  - uap
  - computer-vision
  - geometry
  - python
---

Subtract two range readings from the GoFast video, divide by 13 seconds (the clock at the bottom of the screen goes from 4239 to 4252), and you get 85.5 m/s. That's how quickly the Navy jet and the object were closing on each other. How fast was the object itself?

Watch the water once the tracker locks on. The dot barely moves inside the box, and the ocean goes flying by.

<video id="gf-video" controls muted playsinline preload="metadata" aria-label="Silent GoFast infrared recording from a US Navy F/A-18F" style="display:block;width:100%;aspect-ratio:4/3;max-height:70vh;background:#101c2c" src="/uploads/2026/12/gofast-silent.mp4"></video>
<div id="gf-seek" style="display:flex;gap:10px;flex-wrap:wrap;margin:12px 0">
<button type="button" data-time="19.5" style="padding:10px;cursor:pointer">Frame A · 19.5 s</button>
<button type="button" data-time="32.5" style="padding:10px;cursor:pointer">Frame B · 32.5 s</button>
</div>
<script>
(function () {
  const clip = document.getElementById('gf-video');
  document.querySelectorAll('#gf-seek button').forEach(button => {
    button.addEventListener('click', () => {
      clip.pause();
      clip.currentTime = Number(button.dataset.time);
    });
  });
})();
</script>

*GoFast, January 2015, off Florida. [US Navy](https://www.navair.navy.mil/foia/documents) footage via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Go_Fast_Official_USG_Footage_of_UAP_for_Public_Release.webm). I removed the audio for this clip.*

## The number I could check first

I used the readings transcribed by the Pentagon's All-domain Anomaly Resolution Office (AARO) in [Table I, page 7 of its GoFast report](https://www.aaro.mil/Portals/136/PDFs/case_resolution_reports/AARO_GoFast_Case_Resolution_Card_Methodology_Final.pdf#page=7). I checked both rows against the video. The buttons above pause the clip at 19.5 and 32.5 seconds. Look for 4239 and 4252 on the clock at the bottom of the display. The jet held roughly the same bank angle between them, which makes the turn easier to model.

~~~text
Clock    Range    Look down   Left    Jet altitude
4239 s   4.0 NM      29 deg   49 deg     25,000 ft
4252 s   3.4 NM      35 deg   57 deg     25,010 ft
~~~

The range fell by 0.6 nautical miles, or 1,111 meters. That's where the 85.5 m/s came from. A jet flying toward a stationary buoy would also record a falling range.

I started with the object's **height above the water**. The range is measured along the camera's line of sight. Multiply it by the sine of the depression angle to get the vertical drop from the jet. Subtract that drop from the aircraft altitude.

~~~python
from math import radians, sin

def height_m(jet_ft, range_nm, down_deg):
    return jet_ft * 0.3048 - range_nm * 1852 * sin(radians(down_deg))
~~~

~~~text
 clock   range     down     height    height
  4239   4.0 NM     29 deg    4029 m    13217 ft
  4252   3.4 NM     35 deg    4011 m    13161 ft
~~~

Both estimates put about four kilometers of air between the dot and the ocean. I'd be wary of reading a descent into the 18-meter difference. At the first range, changing the angle by just half a degree changes the height by about 56 meters.

## Following the turn

I needed two camera positions to recover the object's motion. At 190 m/s the F/A-18F travels nearly 2.5 km through the air in those 13 seconds. Its nose also turns about 9.6° to the left, so the two azimuths on the display have different reference directions.

I modeled a level, coordinated turn at a constant 14° bank. The turn rate in radians per second is gravity times the tangent of the bank angle divided by airspeed. I started the jet facing east, traced the arc, then projected each camera range onto the horizontal plane using the cosine of the depression angle. From each end of the arc I drew the corresponding horizontal sightline, measured to the left of the jet's nose.

The distance between the two endpoints divided by 13 gave me **20.2 m/s** in a frame moving with the air at the jet's altitude. That last qualification matters. The wind up there was stronger than the wind near the object.

I used [AARO's wind estimates, page 17](https://www.aaro.mil/Portals/136/PDFs/case_resolution_reports/AARO_GoFast_Case_Resolution_Card_Methodology_Final.pdf#page=17), 52 m/s from 255° at the jet and 30.9 m/s from 265° at the object. The jet's original compass heading is unknown. I rotated the whole construction through 360° in one-degree steps. For each heading I added the upper wind vector to get ground velocity, then subtracted the lower wind vector to find how fast the object moved through the surrounding air.

~~~text
Horizontal speed (m/s)       My model     AARO, p. 1
Over the ground             31.8-72.2     32.0-72.0
Through the local air        2.1-42.4      2.0-41.3
~~~

Each point on the upper graph represents one possible heading. I don't know which heading was more likely. My upper airspeed is about 1.1 m/s higher than AARO's. I used rounded readings and a circular arc. Changing just the bank angle from 14° to 13° moved my intermediate result from 20.2 to 24.4 m/s. A match to the last decimal would be hard to defend.

[![Top graph shows the modeled ground and air speeds across possible jet headings. Bottom graph shows the increasing ocean displacement as a fixed target approaches camera height.](/uploads/2026/12/gofast.png)](/uploads/2026/12/gofast.png)

[Download the Python calculation and plotting code](/uploads/2026/12/gofast.py). It needs Python 3 and Matplotlib. The inputs are in the file.

## What if I stop the object altogether?

For the lower plot I took the flight data out of the problem. I put a camera at 25,000 feet and moved it 120 meters horizontally past a fixed point. I extended the ray from the camera through that point until it hit the water. The diagram shows the two camera positions, A and B, with the horizontal scale exaggerated.

<div id="gf-lab" style="background:#101c2c;color:#edf5ff;border-radius:14px;padding:1em;margin:1.5em 0;font:16px/1.5 system-ui,sans-serif">
<svg viewBox="0 0 520 342" role="img" aria-label="Side view of two rays from cameras A and B crossing at a fixed target and reaching the ocean in reverse order" style="display:block;width:100%;font:17px system-ui,sans-serif">
<rect y="284" width="520" height="58" fill="#183d55"/>
<path d="M0 284H520" stroke="#71cde5"/>
<g fill="#c9d7ed" text-anchor="middle">
<text x="260" y="24">Camera travel 120 m →</text>
<text x="200" y="51" fill="#ffbd71">A</text><text x="320" y="51" fill="#65e6da">B</text>
<text x="260" y="329">Sea level</text>
</g>
<g stroke-width="3" fill="none">
<path id="gf-a" d="M200 60L325 284" stroke="#ffbd71"/>
<path id="gf-b" d="M320 60L195 284" stroke="#65e6da" stroke-dasharray="7 4"/>
</g>
<circle id="gf-endA" cx="325" cy="284" r="5" fill="#ffbd71"/>
<circle id="gf-endB" cx="195" cy="284" r="5" fill="#65e6da"/>
<g id="gf-dot" transform="translate(260 167.52)">
<circle r="7" fill="white" stroke="#101c2c" stroke-width="2"/>
<text x="17" y="5" fill="white" stroke="#101c2c" stroke-width="4" paint-order="stroke">Fixed target</text>
</g>
</svg>
<label for="gf-height">Target height · <output id="gf-ft" for="gf-height">13,000 ft</output></label>
<input id="gf-height" type="range" min="0" max="20000" step="500" value="13000" style="display:block;width:100%;accent-color:#65e6da;margin:1em 0"/>
<div aria-live="polite">Sightline shift at sea level · <strong id="gf-shift" style="color:#65e6da">130 m left</strong></div>
<small>Camera height 25,000 ft · Horizontal and vertical scales differ.</small>
</div>
<script>
(function () {
  const lab = document.getElementById('gf-lab');
  const get = name => lab.querySelector('#gf-' + name);
  const slider = get('height');
  function draw() {
    const h = Number(slider.value);
    const shift = 120 * h / (25000 - h);
    const y = 284 - 224 * h / 25000;
    get('dot').setAttribute('transform', 'translate(260 ' + y + ')');
    for (const [key, x, sign] of [['A',200,1], ['B',320,-1]]) {
      const end = 260 + sign * shift / 2;
      get(key.toLowerCase()).setAttribute('d','M' + x + ' 60L' + end + ' 284');
      get('end' + key).setAttribute('cx',end);
    }
    get('ft').textContent = h.toLocaleString('en-US') + ' ft';
    get('shift').textContent = shift ? Number(shift.toFixed(1)) + ' m left' : '0 m';
  }
  slider.addEventListener('input',draw);
  draw();
})();
</script>

At sea level both rays end at the target. Raise it halfway to the camera and the triangles above and below it are the same size. The camera moves 120 meters to the right and the point it looks at on the water moves 120 meters to the left.

The ratio of the two triangle heights gives the answer for any target below the camera.

~~~python
def sea_shift(camera_travel_m, target_ft, camera_ft=25_000):
    return -camera_travel_m * target_ft / (camera_ft - target_ft)
~~~

~~~text
Target height      Sweep across the sea
        0 ft         0 m |
   12,500 ft      -120 m |######
   13,000 ft      -130 m |######+
   20,000 ft      -480 m |########################
                         # = 20 m, + = 10 m
~~~

Those 130 meters are the distance between two patches of ocean in this experiment. Predicting a pixel displacement in the actual video would require the camera projection and its pointing history. The little experiment isolates one effect, motion parallax.

## What can we conclude?

**Can ordinary physics explain the motion?** Yes. A turning aircraft, wind at two altitudes and several kilometers of separation from the background account for the impression of speed without requiring exceptional flight performance. The two-frame estimate agrees closely with the [published ground-speed range](https://www.aaro.mil/Portals/136/PDFs/case_resolution_reports/AARO_GoFast_Case_Resolution_Card_Methodology_Final.pdf#page=1). Both calculations share the same instrument readings, so this is a check on the geometry using the same evidence.

**Can we identify the object?** No. AARO describes the [limits of the recording on page 4](https://www.aaro.mil/Portals/136/PDFs/case_resolution_reports/AARO_GoFast_Case_Resolution_Card_Methodology_Final.pdf#page=4). The original metadata were unavailable and the image gives little detail about the object's shape. A human-made device remains possible. Nothing in this calculation establishes an extraterrestrial origin.

If I could recover one more measurement, I'd take the jet's compass heading. It would pick out a point on the upper graph. I'd still need a better look at the dot to tell you what it was.
