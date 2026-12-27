'use strict';
    (() => {
      const $ = (s, p = document) => p.querySelector(s);
      const $$ = (s, p = document) => Array.from(p.querySelectorAll(s));

      // Header Scroll Styling
      const header = $('#site-header');
      window.addEventListener('scroll', () => {
        header.classList.toggle('scrolled', window.scrollY > 20);
      }, { passive: true });

      // Mobile Menu Toggle
      const mobileBtn = $('#mobile-menu-btn');
      const mainNav = $('#main-nav');
      if (mobileBtn && mainNav) {
        mobileBtn.addEventListener('click', () => {
          const isOpen = mainNav.classList.toggle('open');
          mobileBtn.setAttribute('aria-expanded', String(isOpen));
        });
        $$('#main-nav a').forEach(link => {
          link.addEventListener('click', () => {
            mainNav.classList.remove('open');
            mobileBtn.setAttribute('aria-expanded', 'false');
          });
        });
      }

      // Action Notification Toast
      const notice = $('#notice');
      const noticeTitle = $('#notice-title');
      const noticeCopy = $('#notice-copy');
      const noticeClose = $('#notice-close');

      if (noticeClose) {
        noticeClose.addEventListener('click', () => notice.classList.remove('show'));
      }

      const showNotice = (title, copy) => {
        noticeTitle.textContent = title;
        noticeCopy.textContent = copy;
        notice.classList.add('show');
        clearTimeout(notice._timer);
        notice._timer = setTimeout(() => notice.classList.remove('show'), 7000);
      };

      $$('[data-buy-plan="lifetime"]').forEach(button => {
        button.addEventListener('click', async () => {
          const email = window.prompt('Enter your email to receive your one-time license:');
          if (!email) return;
          button.disabled = true;
          try {
            const response = await fetch('/api/payments/create-order', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email })
            });
            const order = await response.json();
            if (!response.ok) throw new Error(order.error || 'Could not start checkout.');
            if (!window.Razorpay) throw new Error('Secure checkout could not load. Please try again.');

            const checkout = new window.Razorpay({
              key: order.keyId,
              amount: order.amount,
              currency: order.currency,
              name: 'ElectroShorts',
              description: 'One-time desktop license',
              order_id: order.orderId,
              prefill: { email: order.email },
              theme: { color: '#4f46e5' },
              handler: async payment => {
                const verification = await fetch('/api/payments/verify', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payment)
                });
                const result = await verification.json();
                if (verification.ok) {
                  window.location.assign('/payment-success.html');
                  return;
                }
                showNotice('Payment verification pending', result.error || 'Please contact support with your payment ID.');
                button.disabled = false;
              },
              modal: { ondismiss: () => { button.disabled = false; } }
            });
            checkout.on('payment.failed', failure => {
              showNotice('Payment not completed', failure.error?.description || 'Please try again.');
              button.disabled = false;
            });
            checkout.open();
          } catch (error) {
            showNotice('Checkout unavailable', error.message);
            button.disabled = false;
          }
        });
      });

      $$('[data-buy-plan="monthly"]').forEach(button => {
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            const response = await fetch('/api/payments/create-subscription', { method: 'POST' });
            const subscription = await response.json();
            if (!response.ok) throw new Error(subscription.error || 'Could not start subscription checkout.');
            if (!window.Razorpay) throw new Error('Secure checkout could not load. Please try again.');

            const checkout = new window.Razorpay({
              key: subscription.keyId,
              subscription_id: subscription.subscriptionId,
              name: 'ElectroShorts',
              description: '₹333 monthly subscription',
              theme: { color: '#4f46e5' },
              handler: async payment => {
                const verification = await fetch('/api/payments/verify-subscription', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payment)
                });
                const result = await verification.json();
                if (verification.ok) {
                  window.location.assign('/payment-success.html');
                  return;
                }
                showNotice('Authorization verification pending', result.error || 'Please contact support.');
                button.disabled = false;
              },
              modal: { ondismiss: () => { button.disabled = false; } }
            });
            checkout.on('payment.failed', failure => {
              showNotice('Authorization not completed', failure.error?.description || 'Please try again.');
              button.disabled = false;
            });
            checkout.open();
          } catch (error) {
            showNotice('Subscription checkout unavailable', error.message);
            button.disabled = false;
          }
        });
      });

      // Studio Interactive Data
      const clips = [
        {
          duration: 38,
          start: 754,
          title: "You don't need more ideas",
          score: "VIRAL SCORE · 96 🔥",
          quoteText: ["“You don't need ", "more ideas.", " You need to give the one you believe in a real chance.”"],
          lines: [
            ["YOU DON'T NEED", "MORE IDEAS."],
            ["GIVE THE ONE", "YOU BELIEVE IN"],
            ["A REAL", "CHANCE."]
          ]
        },
        {
          duration: 32,
          start: 1266,
          title: "Start before you're ready",
          score: "VIRAL SCORE · 92 ⚡",
          quoteText: ["“You'll never feel ", "completely ready.", " The first version is how you learn what the next one needs.”"],
          lines: [
            ["YOU'LL NEVER FEEL", "COMPLETELY READY."],
            ["THE FIRST VERSION", "IS HOW YOU LEARN"],
            ["START BEFORE", "YOU'RE READY."]
          ]
        },
        {
          duration: 44,
          start: 1722,
          title: "Consistency isn't a streak",
          score: "VIRAL SCORE · 89 ✨",
          quoteText: ["“Consistency isn't ", "a perfect streak.", " It's deciding that one missed day doesn't get to become your story.”"],
          lines: [
            ["CONSISTENCY ISN'T", "A PERFECT STREAK."],
            ["ONE MISSED DAY", "IS JUST ONE DAY."],
            ["IT ISN'T YOUR", "WHOLE STORY."]
          ]
        }
      ];

      let currentClipIdx = 0;
      let activeColor = 'lime';
      let activeLineIdx = -1;
      let playTimer = null;

      const timeline = $('#timeline');
      const timeDisplay = $('#time-display');
      const sourceTime = $('#source-time');
      const sourceBadgeTime = $('#source-badge-time');
      const shortCaption = $('#short-caption');
      const shortPill = $('#short-pill');
      const transcriptBox = $('#transcript-box');
      const playToggle = $('#play-toggle');
      const appFrame = $('.app-frame');
      const statusIndicator = $('#status-indicator');
      const sourceVideoEl = $('#source-video-el');
      const shortVideoEl = $('#short-video-el');

      const colorMap = {
        lime: '#10b981',
        blue: '#3b82f6',
        yellow: '#f59e0b',
        pink: '#ec4899'
      };

      function formatTime(secs) {
        const m = Math.floor(secs / 60);
        const s = secs % 60;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      }

      function getEffectiveDuration(clip) {
        if (sourceVideoEl && sourceVideoEl.duration && isFinite(sourceVideoEl.duration) && sourceVideoEl.duration > 1) {
          return Math.round(sourceVideoEl.duration);
        }
        return clip.duration;
      }

      function updateRender() {
        const clip = clips[currentClipIdx];
        const totalDur = getEffectiveDuration(clip);
        const val = Math.min(Number(timeline.value), totalDur);
        timeDisplay.textContent = `${formatTime(val)} / ${formatTime(totalDur)}`;
        sourceTime.textContent = `${formatTime(clip.start + val)} / 42:18`;
        if (sourceBadgeTime) sourceBadgeTime.textContent = formatTime(clip.start + val);

        // Sync video time smoothly without premature modulo loops
        if (sourceVideoEl && sourceVideoEl.duration) {
          const target = Math.min(val, Math.max(0, sourceVideoEl.duration - 0.05));
          if (Math.abs(sourceVideoEl.currentTime - target) > 0.4) {
            sourceVideoEl.currentTime = target;
          }
        }
        if (shortVideoEl && shortVideoEl.duration) {
          const target = Math.min(val, Math.max(0, shortVideoEl.duration - 0.05));
          if (Math.abs(shortVideoEl.currentTime - target) > 0.4) {
            shortVideoEl.currentTime = target;
          }
        }

        // Update long video time and master playhead
        const longSecs = clip.start + val;
        const longVideoCurEl = $('#long-video-current-time');
        if (longVideoCurEl) longVideoCurEl.textContent = `Time in Long Video: ${formatTime(longSecs)}`;

        const masterPlayhead = $('#master-playhead');
        if (masterPlayhead) {
          const totalSecs = 2538;
          const pct = Math.min(100, Math.max(0, (longSecs / totalSecs) * 100));
          masterPlayhead.style.left = `${pct}%`;
        }

        // Update face bounding box subtle motion based on timeline
        const faceBox = $('#face-box');
        if (faceBox) {
          const shift = Math.sin(val * 0.4) * 8;
          faceBox.style.transform = `translateX(${shift}px)`;
        }

        // Calculate line index
        const lineIdx = Math.min(clip.lines.length - 1, Math.floor((val / totalDur) * clip.lines.length));
        if (lineIdx === activeLineIdx) return;
        activeLineIdx = lineIdx;

        const [partA, partB] = clip.lines[lineIdx];
        const span = document.createElement('span');
        span.className = 'active-word';
        span.style.color = colorMap[activeColor] || '#10b981';
        span.textContent = partB;

        shortCaption.replaceChildren(document.createTextNode(partA), document.createElement('br'), span);
      }

      function restartLoop() {
        timeline.value = '0';
        if (sourceVideoEl) sourceVideoEl.currentTime = 0;
        if (shortVideoEl) shortVideoEl.currentTime = 0;
        if (sourceVideoEl) sourceVideoEl.play().catch(() => {});
        if (shortVideoEl) shortVideoEl.play().catch(() => {});
        updateRender();
      }

      function setPlaying(play) {
        if (playTimer) {
          clearInterval(playTimer);
          playTimer = null;
        }

        playToggle.setAttribute('aria-pressed', String(play));
        const useEl = $('use', playToggle);
        if (useEl) useEl.setAttribute('href', play ? '#icon-pause' : '#icon-play');

        if (play) {
          const totalDur = getEffectiveDuration(clips[currentClipIdx]);
          if (Number(timeline.value) >= totalDur) {
            timeline.value = '0';
            if (sourceVideoEl) sourceVideoEl.currentTime = 0;
            if (shortVideoEl) shortVideoEl.currentTime = 0;
          }
          if (sourceVideoEl) {
            sourceVideoEl.play().catch(() => {});
          }
          if (shortVideoEl) {
            shortVideoEl.play().catch(() => {});
          }
          updateRender();
          playTimer = setInterval(() => {
            const currentDur = getEffectiveDuration(clips[currentClipIdx]);
            const nextVal = Number(timeline.value) + 1;
            if (nextVal >= currentDur) {
              // After running full video interview time, start loop
              restartLoop();
            } else {
              timeline.value = String(nextVal);
              updateRender();
            }
          }, 1000);
        } else {
          if (sourceVideoEl) sourceVideoEl.pause();
          if (shortVideoEl) shortVideoEl.pause();
        }
      }

      function selectClip(idx) {
        setPlaying(false);
        currentClipIdx = idx;
        activeLineIdx = -1;
        const clip = clips[idx];
        const dur = getEffectiveDuration(clip);

        timeline.max = String(dur);
        timeline.value = '0';
        if (sourceVideoEl) sourceVideoEl.currentTime = 0;
        if (shortVideoEl) shortVideoEl.currentTime = 0;

        $$('.clip-card').forEach((card, i) => {
          card.classList.toggle('active', i === idx);
        });

        // Update crop window header & times
        const clipStartFormatted = formatTime(clip.start);
        const clipEndFormatted = formatTime(clip.start + dur);

        const cropWindowTime = $('#crop-window-time');
        if (cropWindowTime) cropWindowTime.textContent = `${clipStartFormatted} → ${clipEndFormatted}`;

        const shortSourceRefBadge = $('#short-source-ref-badge');
        if (shortSourceRefBadge) shortSourceRefBadge.textContent = `AI CUT FROM ${clipStartFormatted}`;

        const masterClipTag = $('#master-clip-tag');
        if (masterClipTag) masterClipTag.textContent = `CLIP 0${idx + 1} (${dur}s)`;

        // Highlight active segment on master timeline
        $$('.hook-segment-block').forEach((block, i) => {
          block.classList.toggle('active', i === idx);
        });

        // Shift crop box slightly depending on speaker position in each clip
        const cropWindow = $('#crop-window');
        if (cropWindow) {
          const offsets = ['28%', '32%', '25%'];
          cropWindow.style.right = offsets[idx] || '28%';
        }

        if (shortPill) shortPill.textContent = clip.score;

        const mark = document.createElement('mark');
        mark.textContent = clip.quoteText[1];
        transcriptBox.replaceChildren(
          document.createTextNode(clip.quoteText[0]),
          mark,
          document.createTextNode(clip.quoteText[2])
        );

        updateRender();
      }

      // Tab Modes
      const tabMessages = {
        hooks: '✦ Hook Detection Mode · Select a clip to explore highest viral-scoring moments',
        reframe: '⌖ Smart Reframe Mode · AI Speaker tracking centering locked for 9:16 vertical view',
        captions: 'T Kinetic Captions Mode · Customize word pop colors and font styles below'
      };

      function setMode(mode) {
        appFrame.dataset.mode = mode;
        $$('.workflow-tab-btn').forEach(btn => {
          const isSelected = btn.dataset.mode === mode;
          btn.classList.toggle('active', isSelected);
          btn.setAttribute('aria-selected', String(isSelected));
        });
        if (statusIndicator) {
          statusIndicator.textContent = tabMessages[mode] || tabMessages.hooks;
        }
      }

      $$('.workflow-tab-btn').forEach(tab => {
        tab.addEventListener('click', () => setMode(tab.dataset.mode));
      });

      // Clip Cards Clicking
      $$('.clip-card').forEach((card, idx) => {
        card.addEventListener('click', () => selectClip(idx));
      });

      // Hook Segment Blocks on Master Timeline Track
      $$('.hook-segment-block').forEach((block, idx) => {
        block.addEventListener('click', (e) => {
          e.stopPropagation();
          const clipIdx = Number(block.dataset.clip ?? idx);
          selectClip(clipIdx);
        });
      });

      // Transport Click & Range Input
      playToggle.addEventListener('click', () => setPlaying(!playTimer));
      timeline.addEventListener('input', () => {
        const val = Number(timeline.value);
        if (sourceVideoEl && sourceVideoEl.duration) {
          sourceVideoEl.currentTime = Math.min(val, Math.max(0, sourceVideoEl.duration - 0.05));
        }
        if (shortVideoEl && shortVideoEl.duration) {
          shortVideoEl.currentTime = Math.min(val, Math.max(0, shortVideoEl.duration - 0.05));
        }
        updateRender();
      });

      // Video Ended handlers: after running full video interview time, start loop!
      if (sourceVideoEl) {
        sourceVideoEl.addEventListener('ended', () => {
          if (playTimer || !sourceVideoEl.paused) {
            restartLoop();
          }
        });
        sourceVideoEl.addEventListener('loadedmetadata', () => {
          if (sourceVideoEl.duration && isFinite(sourceVideoEl.duration)) {
            selectClip(currentClipIdx);
          }
        });
      }
      if (shortVideoEl) {
        shortVideoEl.addEventListener('ended', () => {
          if (playTimer || !shortVideoEl.paused) {
            shortVideoEl.currentTime = 0;
            shortVideoEl.play().catch(() => {});
          }
        });
      }

      // Color Swatches
      $$('.swatch-btn').forEach(swatch => {
        swatch.addEventListener('click', () => {
          activeColor = swatch.dataset.color;
          $$('.swatch-btn').forEach(btn => btn.classList.toggle('active', btn === swatch));
          activeLineIdx = -1;
          updateRender();
        });
      });

      // Generate Animated Waveform Bars
      const barsContainer = $('#visual-bars');
      if (barsContainer) {
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 36; i++) {
          const b = document.createElement('b');
          const heightPct = 15 + Math.abs(Math.sin(i * 1.5) * Math.cos(i * 0.4)) * 80;
          b.style.setProperty('--h', `${heightPct}%`);
          if (i > 10 && i < 26) b.className = 'hit';
          frag.appendChild(b);
        }
        barsContainer.appendChild(frag);
      }

      // Year
      const yearEl = $('#current-year');
      if (yearEl) yearEl.textContent = String(new Date().getFullYear());

      // Hydrate evergreen Windows release download URLs & metadata
      if (window.ElectroShortsRelease && typeof window.ElectroShortsRelease.hydrateWindowsDownloads === 'function') {
        window.ElectroShortsRelease.hydrateWindowsDownloads();
      }

      // Init
      selectClip(0);
    })();

// A self-contained preview. All changes apply only to the sample on this page.
(() => {
  const editor = document.querySelector('.idea-editor');
  if (!editor) return;
  const get = name => editor.querySelector('#idea-' + name);
  const film = get('film');
  const start = get('in');
  const end = get('out');
  const play = get('play');
  const progress = get('progress');
  const caption = get('caption');
  const height = get('height');
  const highlight = get('highlight');
  const minimum = 0.5;
  const seconds = n => n.toFixed(1) + 's';
  let frame;

  const section = editor.closest('#clip-ideas');
  const gameTools = get('game-tools');
  const split = get('split');
  const source = gameTools.querySelector('.game-source');
  const splitSize = get('split-size');
  const captionInputs = [get('text'), get('base'), highlight, height];
  const defaultGameCaption = ['Insane clutch win', '#ffffff', '#ffda00', '53'];
  let interviewCaption = captionInputs.map(input => input.defaultValue);
  let gameCaption = defaultGameCaption;
  let gaming = false;
  let swapped = false;
  let corner = 'bottom-left';
  let styling = false;

  // Display the two clean regions of the supplied still in both views.
  for (const [zone, parent] of [[get('scene'), source], [get('face'), get('inset')]]) {
    const shot = zone.querySelector('svg');
    parent.prepend(shot.cloneNode(true));
    const background = shot.cloneNode(true);
    background.classList.add('game-blur');
    zone.prepend(background);
  }

  function pressed(button, active) {
    button.setAttribute('aria-pressed', String(active));
  }

  function showTools(showStyle) {
    styling = showStyle;
    gameTools.hidden = !gaming || styling;
    get('caption-tools').hidden = gaming && !styling;
    pressed(get('framing'), !styling);
    pressed(get('style'), styling);
  }

  function paintGame() {
    source.dataset.corner = corner;
    source.setAttribute('aria-label', 'Gameplay with facecam at ' + corner.replace('-', ' '));
    for (const button of gameTools.querySelectorAll('button[data-corner]')) {
      pressed(button, button.dataset.corner === corner);
    }
    split.style.gridTemplateRows = splitSize.value + '% 1fr';
    splitSize.nextElementSibling.value = splitSize.value + '%';
    get('face').style.order = swapped ? '-1' : '1';
    split.setAttribute('aria-label', swapped ? 'Facecam above gameplay' : 'Gameplay above facecam');
    for (const [zone, fit] of [[get('scene'), get('game-fit')], [get('face'), get('cam-fit')]]) {
      const ratio = { cover: 'xMidYMid slice', blur: 'xMidYMid meet', stretch: 'none' };
      zone.querySelector('svg:last-child').setAttribute('preserveAspectRatio', ratio[fit.value]);
      zone.classList.toggle('with-blur', fit.value === 'blur');
    }
  }

  function restoreCaption(values) {
    captionInputs.forEach((input, i) => { input.value = values[i]; });
    paint();
  }

  function switchMode(next) {
    if (gaming === next) return;
    stop();
    const current = captionInputs.map(input => input.value);
    if (gaming) gameCaption = current;
    else interviewCaption = current;
    gaming = next;
    section.classList.toggle('editing-game', gaming);
    pressed(get('interview'), !gaming);
    pressed(get('game'), gaming);
    for (const node of [film, get('crop'), get('trim'), editor.querySelector('.idea-playback'),
      section.querySelector('#idea-interview-copy')]) node.hidden = gaming;
    for (const node of [split, editor.querySelector('.game-tabs'), section.querySelector('#idea-game-copy')]) {
      node.hidden = !gaming;
    }
    section.querySelector('#ideas-title').innerHTML = gaming
      ? 'Keep the play.<br>Show the reaction.' : 'Edit your short<br>before you export.';
    showTools(false);
    if (gaming) paintGame();
    restoreCaption(gaming ? gameCaption : interviewCaption);
  }

  get('interview').addEventListener('click', () => switchMode(false));
  get('game').addEventListener('click', () => switchMode(true));
  get('framing').addEventListener('click', () => showTools(false));
  get('style').addEventListener('click', () => showTools(true));
  gameTools.addEventListener('input', paintGame);
  gameTools.addEventListener('click', event => {
    const button = event.target.closest('button[data-corner]');
    if (!button) return;
    corner = button.dataset.corner;
    paintGame();
  });
  get('swap').addEventListener('click', () => {
    swapped = !swapped;
    paintGame();
  });

  function paint() {
    const pan = get('pan').value + '%';
    film.style.objectPosition = pan + ' center';
    film.style.transformOrigin = pan + ' center';
    film.style.transform = 'scale(' + get('zoom').valueAsNumber / 100 + ')';
    const words = get('text').value.trim().split(/\s+/);
    const focus = gaming ? Math.floor(words.length / 2) : words.length - 1;
    const [before, accent, after] = caption.children;
    before.textContent = focus ? words.slice(0, focus).join(' ') + ' ' : '';
    accent.textContent = words[focus];
    after.textContent = focus < words.length - 1 ? ' ' + words.slice(focus + 1).join(' ') : '';
    caption.style.color = get('base').value;
    accent.style.color = highlight.value;
    get('cycle').style.color = highlight.value;
    caption.style.bottom = height.value + '%';
    for (const name of ['zoom', 'pan', 'height']) {
      get(name).nextElementSibling.value = get(name).value + '%';
    }
  }

  editor.addEventListener('input', event => {
    if (event.target === start || event.target === end) {
      updateCut(event.target);
    } else {
      paint();
    }
  });
  const colors = ['#facc15', '#34d399', '#38bdf8', '#fb7185', '#c4b5fd'];
  get('cycle').addEventListener('click', () => {
    highlight.value = colors[(colors.indexOf(highlight.value) + 1) % colors.length];
    paint();
  });

  caption.addEventListener('pointerdown', event => {
    if (event.isPrimary) caption.setPointerCapture(event.pointerId);
  });
  caption.addEventListener('pointermove', event => {
    if (!caption.hasPointerCapture(event.pointerId)) return;
    const box = caption.parentElement.getBoundingClientRect();
    height.value = Math.round((box.bottom - event.clientY) * 100 / box.height);
    paint();
  });

  function stop() {
    cancelAnimationFrame(frame);
    film.pause();
    play.textContent = 'Play cut';
  }

  function updateCut(changed) {
    stop();
    if (changed === start) {
      start.value = Math.min(start.valueAsNumber, end.valueAsNumber - minimum);
    } else {
      end.value = Math.max(end.valueAsNumber, start.valueAsNumber + minimum);
    }
    start.nextElementSibling.value = seconds(start.valueAsNumber);
    end.nextElementSibling.value = seconds(end.valueAsNumber);
    progress.max = end.valueAsNumber - start.valueAsNumber;
    get('duration').textContent = seconds(progress.max);
    // Show the last selected frame when the editor moves the out point.
    film.currentTime = changed === end ? end.valueAsNumber - 0.04 : start.valueAsNumber;
    progress.value = changed === end ? progress.max : 0;
  }

  function initCut() {
    if (!Number.isFinite(film.duration) || film.duration < minimum) return;
    get('trim').disabled = play.disabled = false;
    start.max = end.max = Math.floor(film.duration * 10) / 10;
    start.value = 0;
    end.value = end.max;
    updateCut(start);
  }

  function tick() {
    progress.value = film.currentTime - start.valueAsNumber;
    if (film.currentTime >= end.valueAsNumber || film.ended) {
      progress.value = progress.max;
      stop();
    } else if (!film.paused) {
      frame = requestAnimationFrame(tick);
    }
  }

  play.addEventListener('click', async () => {
    if (!film.paused) return stop();
    film.currentTime = start.valueAsNumber;
    get('message').hidden = true;
    play.textContent = 'Stop';
    try {
      await film.play();
      tick();
    } catch (error) {
      if (error.name === 'AbortError') return;
      stop();
      get('message').hidden = false;
      get('message').textContent = 'Playback failed. Reload the page to try again.';
    }
  });
  film.addEventListener('ended', stop);
  film.addEventListener('timeupdate', () => {
    if (!film.paused && film.currentTime >= end.valueAsNumber) {
      progress.value = progress.max;
      stop();
    }
  });
  function unavailable() {
    stop();
    get('trim').disabled = play.disabled = true;
    get('duration').textContent = 'Unavailable';
    get('message').textContent = 'The sample video could not load. You can still try the caption controls.';
    get('message').hidden = false;
  }
  get('reset').addEventListener('click', () => {
    if (gaming) {
      swapped = false;
      corner = 'bottom-left';
      splitSize.value = splitSize.defaultValue;
      get('game-fit').selectedIndex = get('cam-fit').selectedIndex = 0;
      restoreCaption(defaultGameCaption);
      paintGame();
      return;
    }
    for (const input of editor.querySelectorAll('input')) {
      if (!gameTools.contains(input)) input.value = input.defaultValue;
    }
    paint();
    if (!film.error && film.readyState) initCut();
  });
  film.addEventListener('loadedmetadata', initCut);
  film.addEventListener('error', unavailable);
  paint();
  if (film.error) unavailable();
  else if (film.readyState) initCut();
})();
