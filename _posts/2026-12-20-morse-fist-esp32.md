---
title: "Can a neural network recognize my Morse fist?"
date: 2026-12-20 12:00:00 -0300
author: paolo
layout: post
permalink: /2026/12/20/morse-fist-esp32/
categories:
  - en-US
tags:
  - amateur-radio
  - morse-code
  - tinyml
  - esp32
  - signal-processing
---

The part of this Morse recording I keep coming back to is the silence between two letters.

[Roger Wendell, WBØJNR](https://rogerwendell.com/hearcw.html) sends CQ three times at the start of a recording he made in 1998. He also put up a slower, computer-generated version of the same message. I downloaded both and measured the pause between the last dot of C and the first dash of Q.

~~~text
                       CQ #1      CQ #2      CQ #3
Paddle recording      140 ms     133 ms     122 ms
Generated audio       201 ms     200 ms     200 ms
~~~

Roger mentions that you can even hear the mechanical clicks of his paddle. I was more interested in whether any of his timing would survive if I threw the sound away.

![Three recorded CQs and three generated CQs aligned at the end of C. After accounting for speed, the pause still varies more in the paddle recording.](/uploads/2026/12/cq-timing.png)

Radio operators call someone's characteristic sending rhythm their *fist*. A friend might recognize it before hearing a call sign. Could a little neural network on my ESP32 do the same for me?

I don't yet have the labeled recording sessions I need to answer that about my own fist. I did get as far as a compiled ESP32 sketch, and the first thing I'd change is the part I put in the title. On the first 96 simulated test calls, a linear model with 64 bytes of constants made exactly the same decisions as the neural network.

[Download the ESP32 sketch, audio analysis, data logger, training code and sample data](/uploads/2026/12/esp32-fist.zip)

## Measuring a pause

The two recordings have different pitches and speeds. I used FFmpeg to decode each to mono at 8 kHz. I found the strongest tone between 300 and 1,200 Hz, shifted it to zero frequency and low-pass filtered the result at 50 Hz. The magnitude gave me a curve that rises when the tone starts and falls when it stops.

I marked a transition where that curve crossed half its 95th-percentile value. The times depend on the threshold. At 30%, the three paddle gaps came out to about 135, 128 and 116 ms. At 70%, they became 145, 138 and 126 ms. The downward trend survived both changes.

I lined up the calls at the end of C and rescaled each one to its own sending speed. Reading the graph from left to right, every colored bar is a press and every empty space is a release.

~~~text
C       − · − ·
Q       − − · −
        8 marks + 7 intervening gaps = 15 durations
~~~

There are five dashes and three dots. At three units per dash and one per dot, that's 18 nominal units of key-down time. I divide the total time spent sending tone by 18 to estimate a dot unit, then divide all 15 durations by that estimate.

The three pauses in the paddle recording become 4.21, 4.03 and 3.69 units. The generated ones sit near 3.0. I can still see the difference after taking out the overall speed.

A paddle and electronic keyer can determine much of the timing of the marks. A straight key leaves both the press and the release to the operator. That distinction matters if I want the network to learn something about the person. These two files give me one operator, one recording session and a machine-generated comparison. Using them as two people would make for a very easy, very silly classification problem.

## A small trap in the timing data

Take the first CQ. The tone was on for a total of about 600 ms. Dividing by 18 gives a dot unit of roughly 33 ms. The gap is 140 ms, a little over four units. Now imagine playing the entire recording at half speed. Both numbers double and their ratio stays put. That's useful if I'd like to recognize someone who feels like sending a little more slowly today.

But suppose I hold just the first dash 20 ms longer. My estimated unit goes up by 20/18 ms. The very same 140 ms gap now measures about 4.08 units. I've changed a feature that describes the silence by changing a sound somewhere else in the call.

That matters when comparing models. Even a classifier that only sees normalized gaps gets some information about the marks through the denominator. And the eight normalized marks always sum to 18, so one of those eight numbers is redundant.

## What fits on an ESP32

For my own key I can skip audio processing entirely. The sketch reads an isolated straight-key contact between GPIO 27 and ground, using the internal pull-up on a classic ESP32 Dev Module. The transmitter stays disconnected.

The sketch waits for the contact to settle for 8 ms and timestamps the edge. At the eighth release it has the 15 numbers. A two-second pause resets an unfinished sequence. The sketch counts transitions. It has no idea whether I actually sent CQ, so the recording tool asks me to confirm each example.

The model has 15 inputs, eight hidden units with a ReLU activation and one output. The output is a signed score. A positive score picks operator 1. Otherwise it picks operator 0.

~~~text
Input to hidden       15 × 8 + 8 = 128
Hidden to output       8 × 1 + 1 =   9
Trainable parameters                137
Means and scales                     30
Total at four bytes each            668 bytes
~~~

That's the storage for the numbers alone. The complete sketch compiled to 299,779 bytes with the Arduino ESP32 3.3.0 core. For a model this small I could export the weights to a C header and run inference with two loops. Training stays on the computer.

## The first six mistakes

I needed examples where I knew who had sent each call. For a bench test I wrote two fictitious operators. Both send the same eight marks. One tends to stretch the first dash and shorten the following gap. The other has the opposite habit. I gave them smaller differences elsewhere in the call too.

The generator starts with an ideal CQ. Each duration gets a fixed adjustment for the style, another adjustment shared by a whole recording session, and a fresh random variation on each call. I multiply by a dot length between 60 and 110 ms and round to whole milliseconds, as the sketch would.

~~~python
duration = round(unit_ms * ideal * exp(style + session + jitter))
~~~

The session term is worth keeping. If my wrist is tired on Tuesday, every call I send that day might be a little off in the same direction. If I randomly put some of Tuesday's calls in training and the rest in testing, the model gets a sneak preview of Tuesday.

I generated ten sessions per style, 24 calls per session. I set aside the last two sessions of each style and learned the means and scales of the 15 inputs from the remaining 384 calls. Here's what happened on the 96 I kept out.

~~~text
                       Predicted A    Predicted B
Generated style A           47              1
Generated style B            5             43
~~~

The exported C++ code agreed with the Python network on all 96 decisions. That includes the six mistakes. I ran the comparison on the host. I still need to test the physical key capture and inference on a board.

## How much of CQ did the network need?

I started with the pause that got me into this. For each style I calculated the average normalized C-to-Q gap in the training set. The two means were 2.79 and 3.29 dot units. Pick the nearer one and you get 67 calls right.

Then I tried logistic regression. It assigns a weight to each timing, adds up the weighted values and chooses a style according to the sign of the result. The linear model got 80 right using just the marks, 87 with the gaps, and 90 with all 15 inputs.

I compared the last set of decisions one at a time. **The linear model and the neural network missed the same six calls.** I could have removed every hidden unit and nobody listening to the output of that test would have noticed.

So I changed which sessions I held out. Each time I put aside one entire session from each style, retrained on the other nine pairs and predicted the 48 calls I'd set aside. The chart shows the number correct on each turn.

![Ten paired holdouts of synthetic CQ calls. The single-gap rule gets 342 of 480 right, marks 419, gaps 449, all timings with logistic regression 456 and the neural net 454.](/uploads/2026/12/esp32-fist.png)

The linear model got 456 of 480 calls right. The neural net got 454. I wouldn't pick a winner on that margin. The same generator supplied every call, and the training sets overlap. What caught my eye was column eight. The gaps alone got 47 of 48 right. Adding the marks brought the linear model down to 42. I can't tell from those 48 calls whether the marks were unusually variable that day or the fit was too sensitive to them.

## Getting from 668 bytes to 64

The linear model needs 15 weights and an intercept. I thought I'd need another 30 floats for the training means and scales. A little algebra gets rid of them.

~~~text
During training     score = b + sum(w[i] * (x[i] - mean[i]) / sd[i])

Once, on the host   v[i] = w[i] / sd[i]
                    c    = b - sum(v[i] * mean[i])

For every CQ        score = c + sum(v[i] * x[i])
~~~

Here x is already in dot units. I still have to estimate the sending speed for every call. The part I can do ahead of time is the standardization learned from the training set.

I exported those 16 numbers as 32-bit floats and checked the resulting C++ loop against the Python classifier. All 96 decisions matched again. The 64 bytes cover the model constants. The logger, the buffer holding the key transitions and the rest of the firmware take additional space. The supplied ESP32 sketch still runs the neural net. The ZIP includes the smaller alternative as a separate host test.

## My next two operators

I'd start with one friend and one straight key. Both of us would send CQ at several speeds, taking turns on the same ESP32. The logger asks me to confirm a clean CQ before it saves anything. I'd keep a count of the rejected attempts too. An operator who has to repeat every third call might have a very different experience from the one suggested by an accuracy score on clean calls.

I'd reserve whole days for testing and compare the two models before changing keys. Then I'd swap in another key. If the classifier stops recognizing me when I adjust the spring, I'll have a rather good excuse to spend the afternoon playing with Morse keys.

There's one more test I can predict without even plugging it in. Hand the key to a third ham and the current code will pick one of us. I haven't given it a way to say “I've never heard this person before.”
