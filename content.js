(() => {
  'use strict';
  const page = LittleLampPage;
  const host = document.createElement('section');
  host.id = 'littlelamp-voice-panel';
  if (document.getElementById(host.id)) return;
  host.setAttribute('aria-label', 'GPT Standard Voice');
  host.innerHTML = `<div class="ll-head"><strong>GPT Standard Voice</strong>
      <button id="ll-fold" type="button" aria-label="收起面板" aria-expanded="true" aria-controls="ll-body">−</button>
    </div>
    <div id="ll-status" role="status">已暂停</div>
    <div class="ll-actions"><button id="ll-start" type="button">开始聊天</button><button id="ll-stop" type="button">停止聊天</button></div>
    <div id="ll-body">
      <meter id="ll-level" min="-90" max="0" value="-90" aria-label="麦克风音量"></meter>
      <p id="ll-detail">音量 —</p>
      <label>静音等待 <output id="ll-secs"></output><input id="ll-silence" type="range" min="2" max="30"></label>
      <label>麦克风阈值 <output id="ll-db"></output><input id="ll-threshold" type="range" min="-75" max="-25"></label>
      <label class="ll-idle-setting">无人说话时暂停
        <select id="ll-idle">
          <option value="5">5 分钟</option>
          <option value="10">10 分钟</option>
          <option value="30">30 分钟</option>
          <option value="0">永不</option>
        </select>
      </label>
      <label class="ll-check"><input id="ll-loop" type="checkbox"> 朗读结束后继续监听</label>
      <div class="ll-actions ll-secondary">
        <button id="ll-finish" type="button">结束录音并发送</button>
        <button id="ll-skip" type="button">跳过朗读</button>
        <button id="ll-test" type="button">试读上一条</button>
      </div>
    </div>`;
  document.body.append(host);
  const $ = id => host.querySelector('#ll-' + id);
  const defaults = { silence: 6, threshold: -52, idleMinutes: 10, continuous: true, folded: false };
  let settings = { ...defaults };
  let run;
  let phase;
  const recording = ['waiting', 'recording', 'countdown'];
  const states = {
    paused: '已暂停', prepare: '正在启用麦克风', waiting: '等待说话', recording: '正在录音',
    countdown: '静音倒计时', transcript: '等待转录', sending: '发送消息', reply: '等待模型回答',
    reading: '正在朗读', error: '发生错误'
  };
  const frame = new EventTarget();
  const observer = new MutationObserver(records => {
    if (run && records.some(record => !host.contains(record.target))) frame.dispatchEvent(new Event('update'));
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function setPhase(next, detail = '') {
    phase = next;
    const label = states[next] + (detail ? ' · ' + detail : '');
    if ($('status').textContent !== label) $('status').textContent = label;
    $('start').disabled = !!run;
    $('stop').disabled = !run;
    $('finish').disabled = !recording.includes(next);
    $('skip').disabled = next !== 'reading';
    $('test').disabled = !!run;
  }

  function releaseMic(session) {
    session.stream?.getTracks().forEach(track => track.stop());
    session.stream = null;
    $('level').value = -90;
    $('detail').textContent = '音量 —';
  }

  function stop(next = 'paused', message = '') {
    const session = run;
    run = null;
    if (session) {
      session.abort.abort();
      releaseMic(session);
      session.context?.close().catch(() => {});
      if (session.ownsDictation) {
        const cancel = page.button('cancel', session.form);
        if (page.enabled(cancel)) cancel.click();
        else if (session.form?.isConnected && session.startingDictation) {
          // The permission prompt can resolve just after Stop. Cancel only the pending start.
          const pending = new MutationObserver(() => {
            if (run || location.pathname !== session.path) return pending.disconnect();
            const lateCancel = page.button('cancel', session.form);
            if (page.enabled(lateCancel)) {
              pending.disconnect();
              lateCancel.click();
            }
          });
          pending.observe(session.form, { attributes: true, childList: true, subtree: true });
          setTimeout(() => pending.disconnect(), 15000);
        }
      }
      const stopRead = session.reply && page.button('stopRead', session.reply);
      if (page.enabled(stopRead)) stopRead.click();
    }
    setPhase(next, message);
  }

  function verify(session) {
    if (run !== session) throw new Error('已停止');
    if (session.path === location.pathname) return;
    // Sending the first message promotes the new-chat URL to a conversation.
    if (session.mayEnterNewChat && session.path === '/' && /^\/c\/[^/]+$/.test(location.pathname)) {
      session.path = location.pathname;
      session.mayEnterNewChat = false;
      return;
    }
    throw new Error('已切换对话');
  }

  function wait(session, predicate, timeout, message) {
    return new Promise((resolve, reject) => {
      const signal = session.abort.signal;
      const timer = setInterval(check, 150);
      const deadline = setTimeout(() => finish(new Error(message)), timeout);
      function finish(error, value) {
        clearInterval(timer);
        clearTimeout(deadline);
        frame.removeEventListener('update', check);
        signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve(value);
      }
      function aborted() { finish(new Error('已停止')); }
      function check() {
        try {
          verify(session);
          const value = predicate();
          if (value) finish(null, value);
        } catch (error) {
          finish(error);
        }
      }
      frame.addEventListener('update', check);
      signal.addEventListener('abort', aborted, { once: true });
      check();
    });
  }

  function openMic(session) {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }
    }).then(stream => {
      if (run !== session || !session.ownsDictation) {
        stream.getTracks().forEach(track => track.stop());
        return null;
      }
      session.stream = stream;
      return stream;
    });
  }

  async function listen(session) {
    verify(session);
    if (page.draft() || page.composer()?.querySelector('[data-composer-attachments] > *')) {
      throw new Error('请先处理输入框里的草稿或附件');
    }
    if (page.button('finish') || page.button('generating') || page.replies().some(reply => page.button('stopRead', reply))) {
      throw new Error('请先结束网页正在进行的操作');
    }
    const start = page.button('start');
    if (!page.enabled(start)) throw new Error('找不到可用的原生听写按钮');
    session.form = page.composer();
    session.userIds = page.userIds();
    session.replyIds = new Set(page.replies().map(page.replyId));
    session.ownsDictation = true;
    session.startingDictation = true;
    session.finish = false;
    session.nativeFinish = false;
    session.manualSend = false;
    setPhase('prepare');
    start.click();

    // Wait for the native stream to open before requesting the independent local meter.
    await wait(session, () => page.button('finish', session.form) && page.button('cancel', session.form),
      25000, '原生听写未启动，请检查麦克风权限');
    session.startingDictation = false;
    const mic = openMic(session).catch(error => { session.micError = error; });
    await wait(session, () => {
      if (session.micError) throw session.micError;
      return session.stream;
    }, 12000, '本地音量检测未启动');
    await mic;
    verify(session);
    await session.context.resume();
    verify(session);
    const source = session.context.createMediaStreamSource(session.stream);
    const analyser = session.context.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const buffer = new Float32Array(analyser.fftSize);
    const detector = LittleLampCore.createDetector();
    const waitingSince = performance.now();
    setPhase('waiting');
    try {
      while (true) {
        verify(session);
        if (session.nativeFinish) break;
        const finish = page.button('finish', session.form);
        if (!finish) throw new Error('原生听写已结束或被取消');
        if (!session.stream.getAudioTracks().some(track => track.readyState === 'live')) {
          throw new Error('本地麦克风已断开');
        }
        analyser.getFloatTimeDomainData(buffer);
        const power = buffer.reduce((sum, sample) => sum + sample * sample, 0) / buffer.length;
        const db = Math.max(-90, 10 * Math.log10(power));
        const now = performance.now();
        const { heard, speaking, remaining, done } = detector.sample(db, now, settings.threshold, settings.silence * 1000);
        $('level').value = db;
        $('detail').textContent = `音量 ${Math.round(db)} dB` +
          (heard && !speaking ? ` · 剩余 ${(remaining / 1000).toFixed(1)} 秒` : '');
        setPhase(!heard ? 'waiting' : speaking ? 'recording' : 'countdown');
        if (session.finish || done) {
          if (!page.enabled(finish)) throw new Error('原生停止听写按钮不可用');
          session.nativeFinish = true;
          setPhase('transcript');
          finish.click();
          break;
        }
        if (!heard && db < settings.threshold && settings.idleMinutes > 0 &&
            now - waitingSince >= settings.idleMinutes * 60_000) {
          return false;
        }
        await sleep(55);
      }
    } finally {
      source.disconnect();
      releaseMic(session);
    }
    session.ownsDictation = false;
    setPhase('transcript');
    return true;
  }

  async function send(session) {
    const sent = () => [...page.userIds()].some(id => !session.userIds.has(id));
    let emptySince = 0;
    const result = await wait(session, () => {
      if (sent()) return 'sent';
      if (session.manualSend) return;
      const idle = page.button('start');
      if (!page.enabled(idle) || page.button('finish') || page.button('cancel')) return;
      const send = page.button('send');
      if (page.draft() && page.enabled(send) && !page.button('generating')) return send;
      if (page.draft()) { emptySince = 0; return; }
      emptySince ||= performance.now();
      if (performance.now() - emptySince > 3500) return 'empty';
    }, 60000, '转录或手动发送超时');
    verify(session);
    if (result === 'empty') return false;
    if (result !== 'sent') {
      setPhase('sending');
      session.mayEnterNewChat = session.path === '/';
      result.click();
      await wait(session, sent, 20000, '网页未确认发送，已停止以避免重复');
    }
    return true;
  }

  async function play(session, reply) {
    session.reply = reply;
    const read = page.button('read', reply);
    if (!page.enabled(read)) throw new Error('找不到可用的原生朗读按钮');
    setPhase('reading');
    read.click();
    await wait(session, () => page.button('stopRead', reply), 20000, '原生朗读未启动');
    await wait(session, () => {
      if (!reply.isConnected) throw new Error('朗读中的回答已离开页面');
      return !page.button('stopRead', reply) && page.button('read', reply);
    }, 3600000, '朗读结束状态未确认');
    session.reply = null;
  }

  async function start(testOnly = false) {
    if (run) return;
    const session = { path: location.pathname, abort: new AbortController() };
    run = session;
    try {
      if (testOnly) {
        if (page.button('generating')) throw new Error('请等待当前回答生成完毕');
        const reply = page.replies().filter(page.completed).at(-1);
        if (!reply) throw new Error('当前页面没有可朗读的回答');
        await play(session, reply);
      } else {
        session.context = new AudioContext();
        session.context.resume().catch(() => {});
        do {
          const shouldSend = await listen(session);
          verify(session);
          if (!shouldSend) {
            stop('paused', '空闲超时');
            return;
          }
          if (!await send(session)) {
            stop('paused', '未识别到文字，请重新开始');
            return;
          }
          setPhase('reply');
          const reply = await wait(session, () => {
            if (page.button('generating')) return;
            return page.replies().filter(node =>
              !session.replyIds.has(page.replyId(node)) && page.completed(node) && page.enabled(page.button('read', node))
            ).at(-1);
          }, 600000, '未找到本轮生成完成的回答');
          await play(session, reply);
          verify(session);
        } while (settings.continuous);
      }
      if (run === session) stop();
    } catch (error) {
      if (run === session) stop('error', error.name === 'NotAllowedError' ? '请检查 Chrome 和 macOS 的麦克风权限' : error.message);
    }
  }

  document.addEventListener('click', event => {
    if (!run || !event.isTrusted) return;
    const target = event.target.closest?.('button');
    if (!target) return;
    if (recording.includes(phase) && target === page.button('finish', run.form)) {
      run.nativeFinish = true;
    }
    if (phase === 'transcript' && target === page.button('send') && page.draft()) {
      run.manualSend = true;
      run.mayEnterNewChat = run.path === '/';
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (!run || !event.isTrusted) return;
    if (event.key === 'Escape') stop();
    if (!run || phase !== 'transcript' || event.target !== page.editor()) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && page.draft() && page.enabled(page.button('send'))) {
      run.manualSend = true;
      run.mayEnterNewChat = run.path === '/';
    }
  }, true);
  document.addEventListener('beforeinput', event => {
    if (run && event.isTrusted && event.target === page.editor() && ['transcript', 'sending'].includes(phase)) {
      stop('paused', '已接管输入框');
    }
  }, true);
  window.addEventListener('pagehide', () => stop());

  $('start').onclick = () => start();
  $('test').onclick = () => start(true);
  $('stop').onclick = () => stop();
  $('finish').onclick = () => { if (run && recording.includes(phase)) run.finish = true; };
  $('skip').onclick = () => {
    const button = run?.reply && page.button('stopRead', run.reply);
    if (page.enabled(button)) button.click();
  };
  function refreshSettings() {
    $('silence').value = settings.silence;
    $('threshold').value = settings.threshold;
    $('idle').value = settings.idleMinutes;
    $('loop').checked = settings.continuous;
    $('secs').textContent = `${settings.silence} 秒`;
    $('db').textContent = `${settings.threshold} dB`;
    $('body').hidden = settings.folded;
    $('fold').textContent = settings.folded ? '+' : '−';
    $('fold').setAttribute('aria-expanded', String(!settings.folded));
    $('fold').setAttribute('aria-label', settings.folded ? '展开面板' : '收起面板');
  }
  function save() {
    refreshSettings();
    chrome.storage.local.set({ littlelampSettings: settings }).catch(() => {});
  }
  $('fold').onclick = () => { settings.folded = !settings.folded; save(); };
  $('idle').onchange = event => {
    settings.idleMinutes = Number(event.target.value);
    save();
  };
  for (const [id, key] of [['silence', 'silence'], ['threshold', 'threshold'], ['loop', 'continuous']]) {
    $(id).oninput = event => {
      settings[key] = id === 'loop' ? event.target.checked : event.target.valueAsNumber;
      save();
    };
  }
  setPhase('paused');
  refreshSettings();
  chrome.storage.local.get('littlelampSettings').then(({ littlelampSettings: saved }) => {
    if (!saved) return;
    settings.silence = Number.isFinite(saved.silence) ? Math.min(30, Math.max(2, saved.silence)) : defaults.silence;
    settings.threshold = Number.isFinite(saved.threshold) ? Math.min(-25, Math.max(-75, saved.threshold)) : defaults.threshold;
    settings.idleMinutes = [0, 5, 10, 30].includes(saved.idleMinutes) ? saved.idleMinutes : defaults.idleMinutes;
    settings.continuous = typeof saved.continuous === 'boolean' ? saved.continuous : defaults.continuous;
    settings.folded = saved.folded === true;
    refreshSettings();
  }).catch(() => {});
})();
