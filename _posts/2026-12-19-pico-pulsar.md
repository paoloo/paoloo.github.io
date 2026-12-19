---
title: "Can a Raspberry Pi Pico detect a pulsar?"
date: 2026-12-19 12:00:00 -0300
author: paolo
layout: post
permalink: /2026/12/19/pico-pulsar/
categories:
  - en-US
tags:
  - raspberry-pi
  - pulsars
  - radio-astronomy
  - embedded
  - c
---

At 163.72 ms I got a lovely narrow peak. I changed the 3 to a 4, ran the same 21 seconds of Green Bank data through my Pico code and got an almost flat line.

I wanted to see where the pulse went. I kept the clock running and started a fresh plot every eighth of the recording.

![The 163.72 ms fold shows a bright vertical stripe in eight time slices. At 164.72 ms the stripe moves left and wraps across the image even though the average above looks almost flat.](/uploads/2026/12/pico-fold.png)

Read the lower panels from top to bottom. Each row contains about 2.68 seconds of data. On the right the pulse walks off the left edge and comes back on the right. It's there in every row. I lost it in the addition.

[Download the Pico UF2, C source, reference output and verification scripts](/uploads/2026/12/pico-fold.zip)

I built the firmware for the original RP2040 Pico and ran its folding calculation as ARM machine code in an emulator. The upper curves show the matching host output. I calculated the eight shorter folds separately in Python. I haven't run this build on a physical board.

## What the telescope did

The [sigpyproc3 test data](https://github.com/FRBs/sigpyproc3/tree/5d8d38fd28f98beaf474e577e4516791b69163c4/tests/data) include a file called GBT_J1807-0847.dat. Its [companion file](https://raw.githubusercontent.com/FRBs/sigpyproc3/5d8d38fd28f98beaf474e577e4516791b69163c4/tests/data/GBT_J1807-0847.inf) identifies the telescope, receiver backend, date and time interval between samples. The observation was made with VEGAS at Green Bank on April 9, 2021.

The file already contains a single stream of intensity measurements. The telescope and the earlier processing have done the work of getting a radio signal into that form. The Pico can start with a list of numbers.

~~~text
Original samples                 131,072
Time between samples           163.84 us
Recording length               21.475 s
After averaging groups of four    32,768
New sampling interval          655.36 us
Replay size                     32 KiB
~~~

I subtracted the median of the four-sample averages, divided by 256, added 32 and rounded to unsigned bytes. Nothing clipped. The offset leaves room below the baseline for noise. These numbers are useful for comparing profiles within this recording. They have no absolute flux calibration.

## A clock that wraps around

[PSR J1807−0847 spins roughly once every 0.1637 seconds](https://academic.oup.com/mnras/article/396/3/1559/1746776). I used 163.72 ms as a trial period. Think of a clock with 64 marks around its face and a hand that makes a complete revolution in that time.

At each sample, I add the intensity to the bin under the hand and increment its count. At the end, I divide each sum by its own count. A pulse arriving at the same phase every turn keeps adding to the same bins. Random fluctuations tend to average out. Radio astronomers call this **phase folding**.

The entire working profile occupies two arrays of 64 unsigned 32-bit integers, 512 bytes between them. The recording lives in flash. The clock runs in sample time, so replaying the data doesn't require a hardware interrupt every 655 microseconds.

~~~c
unsigned k = (uint64_t)phase * 64u / period;
sum[k] += data[i];
count[k]++;
phase += 655360u;
if (phase >= period) phase -= period;
~~~

That cast cost me some debugging. My first version used a 32-bit multiply. At 100 million nanoseconds the clock itself fits comfortably in 32 bits. The product, 6,400,000,000, wraps to 2,105,032,704. At 163.72 ms that sends the sample to bin 12 instead of bin 39.

Here's the useful diagnostic. The largest possible wrapped product is 4,294,967,295. Divide by 163,720,000 and take the integer part. **Bin 26 is the last one the broken code can reach.** Empty bins above that point were a better clue than anything I could see in the pulse. Dividing by a zero count in C is undefined, so I counted how many samples landed in each bin after fixing the multiply.

~~~text
Trial period      Smallest bin count    Largest
163.72 ms                 511              517
164.72 ms                 508              518
~~~

I could avoid the wide multiply by choosing a different clock. Both trial periods and the sample interval are multiples of 40 ns. In those units the step is 16,384 ticks and the longer rotation takes 4,118,000 ticks. Even after multiplying by 64 the product fits easily. I kept nanoseconds in this version because I wanted to be able to change the trial period without remembering which values divide cleanly by 40.

## Losing a pulse in one millisecond

The observation covers about 131 rotations. If my trial clock takes an extra millisecond to make each turn, it falls roughly 131 ms behind by the end. That's about four fifths of a rotation. A narrow pulse gets spread over much of the plot.

~~~text
Trial period    Peak    Median    Peak minus median
  163.72 ms    93.53     32.13           61.40
  164.72 ms    36.45     35.33            1.12
~~~

Those are scaled intensity differences. A signal-to-noise ratio would also need a noise estimate. The starting point of the file sets phase zero, so the location of the peak on the horizontal axis is arbitrary.

The lower half of the figure gives a more direct check. I found the brightest bin in each of the eight slices, numbering the bins from zero.

~~~text
Slice              1   2   3   4   5   6   7   8
163.72 ms         28  28  28  28  28  28  28  27
164.72 ms         24  18  10   5  62  56  51  45
~~~

The jump from 5 to 62 looks spectacular until you remember that 62 is two bins to the left of zero. Unwrap the second row and it reads 24, 18, 10, 5, −2, −8, −13, −19. The peak moved 43 bins between the centers of the first and last slices.

How many did I expect? In a time T, a clock of period P makes T/P turns. Subtract the readings of the two clocks, multiply by 64, and use seven slice intervals for the time between those centers.

~~~python
T = 7 * 4096 * 0.00065536
drift = 64 * T * (1 / 0.16372 - 1 / 0.16472)
# 44.59 bins
~~~

The prediction is within two bins of the measured displacement. A maximum in a noisy, several-bin-wide pulse is a pretty crude clock. Still, I like being able to account for that diagonal streak with one subtraction.

## Which period wins if I let the computer pick?

I ran a little period search on the host, from 162.72 to 164.72 ms in steps of 10 microseconds. For each trial I kept the height of the brightest bin above the median. Then I changed how finely I divided the rotation.

~~~text
Bins     Best trial     Width of one bin near 163.72 ms
 16      163.66 ms                  10.23 ms
 32      163.70 ms                   5.12 ms
 64      163.71 ms                   2.56 ms
128      163.72 ms                   1.28 ms
~~~

At 64 bins, a period change of just 10 microseconds accumulates to about half a bin across the observation. That can move the brightest part of the pulse from a bin boundary into the middle of a bin. My choice of score rewards that. The table tells me how to get a tall peak out of this particular file. I'd want a longer observation, a timing reference and a correction for the telescope's motion before quoting a precise spin period. The accompanying file explicitly says the samples haven't been referred to the Solar System barycenter.

## Checking the ARM code

I checked the C implementation against a NumPy calculation that gets phase directly from the sample number. I then compiled the folding function separately for the Cortex-M0+ and ran it in [RP2040js](https://github.com/wokwi/rp2040js). Both trial periods matched the host calculation in all 64 bins at the precision printed by the firmware.

## Taking it to the board

The ZIP includes the input inside the UF2. Loading it replaces the current program on the Pico. With the board in BOOTSEL mode, copy the file to RPI-RP2 and open the USB serial port after it reboots. The firmware prints two CSV rows about every three seconds. The first value is the trial period in nanoseconds. Divide the remaining 64 values by 1,000 to get the plotted units.

This is a recovery of a known pulsar from recorded data. A blind search would have to try many periods and account for the chances of finding a peak in noise. For this experiment I like how little I had to change to lose the pulsar again. One extra millisecond per turn was plenty.
