---
title: "Can an MSX detect an exoplanet?"
date: 2026-12-18 12:00:00 -0300
author: paolo
layout: post
permalink: /2026/12/18/msx-transit/
categories:
  - en-US
tags:
  - msx
  - z80
  - astronomy
  - exoplanets
  - assembly
---

I tried to save 1,718 bytes on an MSX and lost a planet.

I had a stretch of Kepler data with more holes than usable measurements. Closing up the holes seemed like an easy way to save RAM. The strongest signal moved from 108 samples to 101, and most of its strength went with it.

Then things got stranger. I shuffled the light curve, ran the Z80 search again and got exactly the same winning period as I had with the original observations. That's why the program now prints two numbers.

![MSX BASIC 1.0 running TRANSIT.BIN and SHUFFLE.BIN. Both print 108, followed by scores of 06710 and 01139 respectively.](/uploads/2026/12/msx-results.png)

*Two runs on the same virtual MSX. The second file has identical machine code and the same 3,072 data bytes in a different order.*

The program is Z80 assembly, and the entire binary, observations included, comes to 3,733 bytes.

[Download TRANSIT.BIN, the assembly source and the tests](/uploads/2026/12/msx-transit.zip)

## A byte for every half hour

I used [Kepler's second quarter of observations of KIC 10666592](https://stpubdata.s3.amazonaws.com/kepler/public/lightcurves/0106/010666592/kplr010666592-2009259160929_llc.fits). This is HAT-P-7, a star with a known transiting planet. Every time the planet crosses the face of the star, the recorded light drops a little. The job I gave the Z80 was to find the spacing that makes those dips line up.

Python did the archive work. I read the corrected flux column, PDCSAP_FLUX, and kept the first 3,072 cadence slots. A cadence is one step of the observing clock, about 29.4 minutes here. My conservative cut kept only finite readings with every quality flag clear. That left just 1,354 usable measurements.

Suppose the telescope gives me a good measurement at noon and the next usable one arrives a day later. If I put them in consecutive bytes, the Z80 thinks they're half an hour apart. The program has no timestamps. The address **is** the clock.

So I subtracted the first Kepler cadence number from every subsequent one and used the result as an array index. A rejected measurement leaves a zero at its address. I'll come back to the price of using zero for two different things.

Each accepted reading became one signed byte. I used the median of the accepted readings as the reference brightness.

~~~python
depth = round((1 - flux / reference) * 16384)
~~~

A drop of one percent would take 164 counts, too much for a signed byte. This scale works for this particular star. The measured values ran from −4 to 112, so none hit the clipping limits. One count represents about 61 parts per million of the reference flux. A positive number means the star got dimmer.

## Twenty-five guesses

Imagine writing the bytes in rows of 108. Add down each column. A dip that repeats every 108 measurements keeps landing on the same few columns. Get the row length wrong and it walks sideways down the page.

The Z80 tries row lengths from 96 through 120. For each one it keeps a running sum per column and scores the strongest group of five adjacent columns, wrapping around the end. Five cadences cover about two and a half hours. This is a deliberately narrow search around a known planet with one assumed transit width.

The arithmetic I cared about most was the addition of a signed byte to a 16-bit sum. Here A holds the byte, E contains its sign extension, and HL points to the low byte of the sum.

~~~text
    add a,(hl)
    ld (hl),a
    inc hl
    ld a,e
    adc a,(hl)
    ld (hl),a
~~~

The carry survives the pointer increment. Even at the shortest trial period a column holds at most 32 samples. Five columns of 32 samples at 127 counts each give 20,320, comfortably inside a signed 16-bit word.

## Where the planet went

![The Z80 peaks at 108 when gaps keep their addresses. Compacting the same measurements on the host gives a weaker maximum at 101.](/uploads/2026/12/msx-transit.png)

I ran the compact version on the host, using exactly the same 1,354 accepted bytes in their original order. Once the holes are gone, the best five-column sum falls from 6,710 to 1,719. At the original period it falls even further, to 1,267. The new peak at 101 has no simple conversion to days. How long 101 retained samples took depends on where you started counting.

I also tried being considerably more brutal with the *values*. Changing the multiplier from 16,384 to 128 left only 82 nonzero entries in the whole array. The winner was still 108. At the other extreme, a multiplier of 32,768 clipped 82 measurements and still gave 108. I wouldn't use either setting to measure a transit depth. For this very deep, repeated transit, I could throw away most of the brightness precision before I could afford to throw away the clock.

## A look inside the winning box

These are the five columns that won at 108. I reconstructed the counts on the host, where I still have the original quality flags.

~~~text
Column index          12    13    14    15    16
Sum                  896  1494  2145   882  1293
Usable readings       14    16    20     8    12
Mean per reading    64.0  93.4 107.3 110.3 107.8
~~~

Look at columns 14 and 15. The sum more than halves in a single step. You could easily mistake that for the star coming back into view. Divide by the number of usable measurements and column 15 is actually a little deeper.

The 70 readings in the box average 95.86 counts. The other 1,284 average 1.48. Subtracting the two and dividing by 16,384 gives a rough brightness difference of **0.576%**. This is a contrast for a box I chose to maximize the signal. The actual transit has sloping sides, and a five-column box misses some of them.

Here's the catch for a second version of the MSX program. A byte equal to zero could be a rejected reading or a perfectly good one close to the median. I can't recover that table from the current binary alone. Since the encoder clips at −127, I have a spare byte value, −128. I could reserve it for missing data and spend another 120 bytes on one coverage counter per column. At most 32 observations land in any column. Even the counters can be bytes.

## Why I printed the score

I checked all 25 Z80 scores against a NumPy implementation, including a second run with a shuffled copy of the byte array.

~~~text
                       best period     score
Kepler                      108         6710
Shuffle, seed 7             108         1139

Adjacent periods in the original data
       106    107    108    109    110
      1522   2695   6710   2552   1274
~~~

I ran another check on the host. Across 100 permutations, including seed 7, the largest score in each search ranged from 1,026 to 1,477. If I only print the winning period, those two runs look identical.

I repeated the 100 shuffles with the gaps nailed to their original addresses, moving only the accepted values. The highest score rose from 1,477 to 1,504. Neither test preserves the time correlations of the original noise, so I wouldn't use either to put odds on a discovery.

There was still a puzzle. A five-cadence window is rather narrow. Why did an integer period work at all?

The winning period works out to **2.20683 days** using the FITS cadence interval. The [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/cgi-bin/DisplayOverview/nph-DisplayOverview?objname=HAT-P-7&type=PLANET_HOST) lists about 2.20474 days for HAT-P-7 b. That's a difference of roughly three minutes on a grid spaced nearly half an hour apart.

The rounding error matters a little more on each orbit. Over the 3,072 slots, a 108-column fold slips by about 2.9 columns relative to the catalog period. At 107 it slips by 25.6 columns in the other direction. On a longer recording I'd keep a fractional remainder and occasionally advance the start of the next row by one sample. That would give me fractional periods without asking the Z80 to do floating-point arithmetic.

## Trying it on an MSX

The CPU test catches the BIOS call that prints each character. That let me check the numbers, but I also wanted to know whether BASIC would load the file, run it and give me the prompt back.

I ran [MSXPen](https://msxpen.com/)'s [WebMSX 6.0.4](https://msxpen.com/wmsx/wmsx.js) locally, using its MSX1A configuration and Disk BASIC 1.0. I put the two binaries and a BASIC plotter on a virtual disk and captured the emulator display. The code was assembled with SjASM. I haven't run it on a physical MSX.

![The virtual disk contains TRANSIT.BIN and SHUFFLE.BIN. CLEAR reserves RAM before the first load.](/uploads/2026/12/msx-disk.png)

The first seven bytes of the file are worth a look if you're trying this on your own machine.

~~~text
FE   00 C0   8D CE   00 C0
     start   end     entry
~~~

The addresses are little-endian. BASIC loads the payload from C000 through CE8D inclusive and starts executing at C000. The arithmetic comes out to 3,726 bytes in RAM plus seven bytes on disk. I used CLEAR to put the top of BASIC's memory just below the code. On a machine with disk BASIC and that RAM available, start a fresh session and try both files.

~~~text
CLEAR 200,&HBFFF
BLOAD "TRANSIT.BIN",R

BEST CADENCE COUNT: 108
SCORE: 06710

BLOAD "SHUFFLE.BIN",R
BEST CADENCE COUNT: 108
SCORE: 01139
~~~

## I wanted the MSX to draw it too

The Z80 has already calculated all 25 scores by the time it prints the winner. It leaves them in RAM. That's enough to draw the whole search on the MSX without sending a single number back to Python.

I added a little Disk BASIC program to the [download](/uploads/2026/12/msx-transit.zip). Mount TRANSIT.DSK in drive A and type this in a fresh BASIC session.

~~~text
RUN "PLOT.BAS"
~~~

![WebMSX SCREEN 2 plot of the Kepler data. A tall yellow bar at 108 stands above its purple neighbors.](/uploads/2026/12/msx-plot.png)

*The original Kepler measurements. Each bar represents one trial period, starting at 96 on the left.*

Press **Space** and watch what happens to the yellow bar.

![The shuffled MSX plot still highlights 108, but the maximum barely rises above the other bars.](/uploads/2026/12/msx-shuffle.png)

*Same scale, same winning period. The shuffled data barely have a peak.*

The assembler listing puts the first score at C162 hex. Each score occupies two bytes, low byte first. Here's the entire interface between BASIC and the Z80.

~~~text
400 FOR I=0 TO 24:A=&HC162+2*I
410 S(I,J)=PEEK(A)+256*PEEK(A+1)
420 NEXT:RETURN
~~~

I have to save the first set of scores before loading the second binary because both use exactly the same addresses. Once they're in the BASIC array, switching screens just redraws the bars. **Esc** takes me back to BASIC.

The one thing I didn't want was automatic scaling. If each graph stretched its highest bar to the top of the screen, the shuffle would get a yellow bar just as tall as the real one. At 64 counts per pixel, the real peak is 105 pixels high. The shuffled one gets 18.
