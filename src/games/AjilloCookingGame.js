import { ResultFXManager } from '../ui/ResultFX.js';
import { ResultRanking } from '../ui/FlowMenuManager.js';
import { localizeHtml, t } from '../i18n/runtime.js';
import { finishRankingRun, startRankingRun } from '../ranking/client.js';
import * as THREE from 'three';
import { CookingStageModels } from '../models/CookingModels.js';
import { getCommentForScore } from '../data/SquidTiersAndComments.js';
import { MiniGameCoach, GuideStore, drawGhostSwipe, drawGhostTap, drawGhostHold, drawGhostShuttle, drawGhostCircle } from '../ui/MiniGameCoach.js';
import { adaptText } from '../ui/DeviceProfile.js';
import { SlashFX, drawOutlinedText, labelPx, setGameFont, haptic } from '../ui/SlashFX.js';
import { judgeLine, circleDeviation, JUDGE_MESSAGES } from './SwipeJudge.js';

const COOK_STEPS_10 = [
  { id: 'score_arm', title: 'イカ足の隠し包丁',             hint: 'イカ足を、ななめに2回なぞる',            rule: 'count', type: 'multi_cut',   count: 2, coach: 'intro', maxScore: 4500 },
  { id: 'slice_arm', title: 'イカ足の輪切り',               hint: '光る線を、縦に5回なぞって切る',          rule: 'count', type: 'slice_arm',   count: 5, maxScore: 5200 },
  { id: 'garlic',    title: 'ニンニクをつぶして刻む',       hint: 'ニンニクを3回タップする',                rule: 'count', type: 'multi_tap',   count: 3, maxScore: 4600 },
  { id: 'veggies',   title: '唐辛子・きのこ・トマトの下ごしらえ', hint: '具材を1つずつ、縦になぞって切る', rule: 'count', type: 'multi_cut',   count: 3, maxScore: 4700 },
  { id: 'pour_oil',  title: 'オリーブオイルを注ぐ',         hint: '長押しで注ぎ、緑に入ったら指をはなす',  rule: '長押し', ruleWarn: true, type: 'hold_fill', coach: 'hold', maxScore: 5200 },
  { id: 'aroma',     title: '弱火で香りを出す',             hint: '指を左右に動かして、火を緑の中に保つ',  rule: '時間内', ruleWarn: true, type: 'heat_keep', coach: 'heat', maxScore: 5400 },
  { id: 'drop_in',   title: '具材をスキレットへ',           hint: '下から上へ、勢いよくなぞって入れる',    rule: 'すばやく', ruleWarn: true, type: 'swipe_up', maxScore: 4800 },
  { id: 'toss_cook', title: 'トングで混ぜて火を通す',       hint: '指をはなさずに左右に動かし、緑ではなす', rule: 'はなさない', ruleWarn: true, type: 'toss_cook', coach: 'toss', maxScore: 5600 },
  { id: 'mills',     title: '塩と黒こしょうをひく',         hint: '円にそって3〜4周回し、緑ではなす',      rule: 'はなさない', ruleWarn: true, type: 'mill_circle', coach: 'mill', maxScore: 5200 },
  { id: 'parsley',   title: 'パセリで仕上げ',               hint: 'スキレットを3回タップしてパセリを散らす', rule: 'count', type: 'multi_tap',   count: 3, maxScore: 4800 }
];

// Salt & pepper mill: the target shown on screen is 3.0-4.0 turns.
const MILL_MIN = 3.0;
const MILL_MAX = 4.0;

// Pause cards only for rules that a first-time player cannot guess from the screen.
const COOK_COACH_CARDS = {
  intro: {
    id: 'intro', demo: 'swipe',
    title: '光る線を、矢印の向きになぞろう',
    html: '黄色い丸がスタート地点です。いまやることは、いつも画面の上に出ます。'
  },
  hold: {
    id: 'hold', demo: 'hold',
    title: '長押しで注いで、緑で指をはなす',
    html: '押している間だけオイルが出ます。下のゲージが<b>緑</b>に入ったら指をはなそう。入れすぎると溢れます。'
  },
  heat: {
    id: 'heat', demo: 'shuttle',
    title: '火の強さを、緑の中に保つ',
    html: '火は勝手にゆれ動きます。指を置いたまま左右に動かし、黄色の丸を<b>緑</b>の中に入れ続けよう。時間がかかりすぎると焦げます。'
  },
  toss: {
    id: 'toss', demo: 'shuttle',
    title: '指をはなさずに、左右に動かし続ける',
    html: '動かすほど火が通ります。ゲージが<b>緑</b>に入ったら指をはなそう。指をはなした時点の焼き加減で決まります。'
  },
  mill: {
    id: 'mill', demo: 'circle',
    title: '指をはなさずに、円をなぞって回す',
    html: '<b>3〜4周</b>回して、文字が緑になったら指をはなします。指をはなした時点の回数で決まります。'
  }
};

export class AjilloCookingGame {
  constructor(rootContainer, audio, callbacks = {}, resultFX = null) {
    this.root = rootContainer;
    this.audio = audio;
    this.callbacks = callbacks;
    this.resultFX = resultFX;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1b1511);
    this.camera = new THREE.PerspectiveCamera(44, 1, 0.1, 60);
    this.camera.position.set(0, 4.6, 4.2);
    this.camera.lookAt(0, 0.25, 0);

    this.scene.add(new THREE.HemisphereLight(0xfff0d6, 0x2d2218, 1.35));
    const key = new THREE.DirectionalLight(0xfff6e5, 2.0);
    key.position.set(4, 8, 5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffcb8c, 0.9);
    rim.position.set(-5, 4, -4);
    this.scene.add(rim);

    this.models = new CookingStageModels(this.scene);

    this.active = false;
    this.mode = 'PLAY';
    this.stepIdx = 0;
    this.cookResults = [];
    this.totalScore = 0;
    this.time = 0;
    this.feedbackTimer = 0;

    this.pointerDown = false;
    this.dragStart = { x: 0, y: 0 };
    this.dragCurrent = { x: 0, y: 0 };
    this.trail = [];
    this.subCount = 0;
    this.fillLevel = 0;
    this.heatDial = 0.48;
    this.heatGoodTime = 0;
    this.heatElapsed = 0;
    this.heatFingerX = 0.48;
    this.heatTarget = 0.1;
    this.heatTargetLow = true;
    this.heatGustTimer = 0;
    this.tossProgress = 0;
    this.panShakeX = 0;
    this.fx = new SlashFX();
    this.millSweep = 0;
    this.lastAngle = null;
    this.seCooldown = 0;
    this._projVec = new THREE.Vector3();
    this.touchedThisStep = false;
    this.stepIdle = 0;

    this._buildUI();
    this.coach = new MiniGameCoach(rootContainer, 'cook');
  }

  _buildUI() {
    this.el = document.createElement('div');
    this.el.className = 'mg-overlay hidden';
    this.el.innerHTML = localizeHtml(`
      <canvas class="mg-gesture-canvas" id="cook-guide-canvas"></canvas>
      <div class="mg-top-card" id="cook-top">
        <div class="mg-step-badge" id="cook-step-title">調理工程 1 / 10</div>
        <div class="mg-hint-row">
          <span class="mg-rule-chip hidden" id="cook-rule"></span>
          <div class="mg-hint-text" id="cook-hint">光る線にそってなぞろう</div>
        </div>
        <div class="mg-prog-bar"><div class="mg-prog-fill" id="cook-prog"></div></div>
      </div>
      <div class="mg-feedback" id="cook-feedback">GOOD!</div>

      <div class="mg-res-screen hidden" id="cook-res-screen">
        <div class="mg-res-card" id="cook-res-card">
          <div class="res-tier-ribbon" id="cook-res-ribbon">RESULT</div>
          <div class="mg-step-badge">ダイオウイカのアヒージョ 結果発表（全10工程）</div>
          <div class="mg-res-rank-row">
            <span class="mg-res-rank" id="cook-res-rank">S</span>
            <span class="mg-res-score" id="cook-res-score">0 点</span>
          </div>
          <div class="result-ranking" aria-live="polite">
            <span data-result-position></span><span data-result-play-count></span>
          </div>
          <div class="mg-res-comment" id="cook-res-comment">--</div>
          <div class="mg-res-dots" id="cook-res-dots"></div>
        </div>
        <div class="mg-result-footer">
          <button type="button" class="mg-btn x-btn" id="cook-btn-x" data-result-share>Xでシェア</button>
          <button type="button" class="mg-btn" id="cook-btn-home">ホームに戻る</button>
        </div>
      </div>
    `);
    this.root.appendChild(this.el);

    this.guideCanvas = this.el.querySelector('#cook-guide-canvas');
    this.gCtx = this.guideCanvas.getContext('2d');
    this.elTop = this.el.querySelector('#cook-top');
    this.elStepTitle = this.el.querySelector('#cook-step-title');
    this.elHint = this.el.querySelector('#cook-hint');
    this.elRule = this.el.querySelector('#cook-rule');
    this.elProg = this.el.querySelector('#cook-prog');
    this.elFeedback = this.el.querySelector('#cook-feedback');
    this.elResScreen = this.el.querySelector('#cook-res-screen');
    this.elResRank = this.el.querySelector('#cook-res-rank');
    this.elResScore = this.el.querySelector('#cook-res-score');
    this.elResComment = this.el.querySelector('#cook-res-comment');
    this.elResDots = this.el.querySelector('#cook-res-dots');
    this.rankingResult = new ResultRanking('cooking', this.el);

    this.el.querySelector('#cook-btn-home').addEventListener('click', () => {
      this.hide();
      if (this.callbacks.onReturnHome) this.callbacks.onReturnHome();
    });

    const toNorm = (e) => {
      const r = this.guideCanvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };

    this.guideCanvas.addEventListener('pointerdown', (e) => {
      if (!this.active || this.mode !== 'PLAY' || this.coach.isBlocking()) return;
      e.preventDefault();
      // Keep receiving the move / release even if the mouse leaves the canvas while dragging.
      try { this.guideCanvas.setPointerCapture(e.pointerId); } catch (_) {}
      const pt = toNorm(e);
      this.pointerDown = true;
      this.touchedThisStep = true;
      this.stepIdle = 0;
      this.dragStart = pt;
      this.dragCurrent = pt;
      this.trail = [pt];
      this.stroke = [pt];
      this.heatFingerX = pt.x;
      this.lastAngle = Math.atan2(pt.y - 0.50, pt.x - 0.50);

      const step = COOK_STEPS_10[this.stepIdx];
      if (step.type === 'multi_tap') {
        this.subCount++;
        if (step.id === 'garlic') {
          this.audio?.playChop();
          this.models.triggerGarlicTap(this.subCount);
        } else {
          this.audio?.playSprinkle();
          this.models.triggerParsleyTap(this.subCount);
        }
        if (this.subCount >= step.count) {
          this._finishStep(true, Math.round(step.maxScore * 0.96), step.id === 'garlic' ? '香り立つ綺麗な刻みニンニク！' : '彩り完璧なパセリ仕上げ！');
        } else {
          this._refreshRuleChip();
        }
        this.pointerDown = false;
      }
    });

    this.guideCanvas.addEventListener('pointermove', (e) => {
      if (!this.active || this.mode !== 'PLAY' || !this.pointerDown) return;
      e.preventDefault();
      const pt = toNorm(e);
      this.trail.push(pt);
      if (this.trail.length > 26) this.trail.shift();
      this.stroke.push(pt);

      const step = COOK_STEPS_10[this.stepIdx];
      if (step.type === 'multi_cut' || step.type === 'slice_arm') {
        this.models.knifeTargetX = (pt.x - 0.5) * 3.4;
      } else if (step.type === 'heat_keep') {
        this.heatFingerX = pt.x;
      } else if (step.type === 'toss_cook') {
        const dx = pt.x - this.dragCurrent.x;
        this.panShakeX = (pt.x - 0.5) * 2.2;
        this.models.stirPhase += dx * 6.5;
        this.tossProgress = Math.min(1.35, this.tossProgress + Math.abs(dx) * 0.42);
        this.models.setLiveDoneness(this.tossProgress);
        if (Math.abs(dx) > 0.025 && this.seCooldown <= 0) {
          this.audio?.playToss();
          this.seCooldown = 0.22;
        }
      } else if (step.type === 'mill_circle') {
        const a = Math.atan2(pt.y - 0.50, pt.x - 0.50);
        let da = a - this.lastAngle;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        this.millSweep += Math.abs(da);
        this.lastAngle = a;
        const turns = this.millSweep / (Math.PI * 2);
        // Tell the player the moment the target is reached (sound + vibration), once.
        if (turns >= MILL_MIN && !this.millCued) {
          this.millCued = true;
          this.audio?.playStepOK();
          haptic(30);
        }
        // Past the target: stop right away instead of letting the player spin on and on.
        if (turns > MILL_MAX) {
          this.pointerDown = false;
          this.trail = [];
          this._finishStep(false, Math.round(step.maxScore * 0.22), '回しすぎて塩の雪山に！');
          return;
        }
        if (Math.abs(da) > 0.06) {
          this.models.millGrinding = 1.0;
          if (this.seCooldown <= 0) {
            this.audio?.playMillGrind();
            this.seCooldown = 0.16;
          }
        }
      }
      this.dragCurrent = pt;
    });

    const onUp = () => {
      if (!this.active || this.mode !== 'PLAY' || !this.pointerDown) return;
      this.pointerDown = false;
      this.panShakeX = 0;
      const step = COOK_STEPS_10[this.stepIdx];
      const dx = this.dragCurrent.x - this.dragStart.x;
      const dy = this.dragCurrent.y - this.dragStart.y;
      this.trail = [];

      if (step.type === 'multi_cut' || step.type === 'slice_arm') {
        const line = Math.hypot(dx, dy) > 0.04 ? this._judgeCut(step) : null;
        if (line && !line.ok) {
          this.audio?.playStepNG();
          this.elFeedback.textContent = t(JUDGE_MESSAGES[line.reason]);
          this.elFeedback.className = 'mg-feedback show ng';
          this.feedbackTimer = 1.0;
        } else if (line && line.ok) {
          this.audio?.playChop();
          const cw = this.guideCanvas.width, ch = this.guideCanvas.height;
          this.fx.addSlash(this.dragStart.x * cw, this.dragStart.y * ch, this.dragCurrent.x * cw, this.dragCurrent.y * ch);
          if (step.type === 'slice_arm') {
            this.models.triggerSliceCut(this.subCount);
          } else if (step.id === 'score_arm') {
            this.models.triggerScoreSlash(this.subCount + 1);
          } else if (step.id === 'veggies') {
            this.models.triggerVeggieCut(this.subCount + 1);
          }
          this.subCount++;
          if (this.subCount >= step.count) {
            this._finishStep(true, Math.round(step.maxScore * 0.96), step.type === 'slice_arm' ? '吸盤付き輪切り5枚完成！' : '鮮やかな包丁さばき！');
          } else {
            this._refreshRuleChip();
          }
        }
      } else if (step.type === 'hold_fill') {
        const ok = this.fillLevel >= 0.56 && this.fillLevel <= 0.86;
        const st = this.fillLevel < 0.56 ? 'dry' : (this.fillLevel > 0.86 ? 'overflow' : 'ok');
        const msg = st === 'ok' ? '黄金オイルちょうどいい量！' : (st === 'dry' ? '油が少なすぎた…' : '入れすぎて溢れた！');
        this._finishStep(st, Math.round(step.maxScore * (ok ? 0.96 : 0.24)), msg);
      } else if (step.type === 'swipe_up') {
        const ok = dy < -0.12;
        if (ok) this.audio?.playSizzle();
        this._finishStep(ok, Math.round(step.maxScore * (ok ? 0.96 : 0.25)), ok ? 'ジュワーッ！最高の投入！' : '勢いが足りずこぼれた…');
      } else if (step.type === 'toss_cook') {
        if (this.tossProgress > 0.08) {
          const ok = this.tossProgress >= 0.72 && this.tossProgress <= 1.08;
          const st = this.tossProgress < 0.72 ? 'raw' : (this.tossProgress > 1.08 ? 'burnt' : 'ok');
          const msg = st === 'ok' ? 'プリッと最高の火入れ！' : (st === 'raw' ? 'まだ半生だった…' : '火を入れすぎて黒焦げ！');
          this._finishStep(st, Math.round(step.maxScore * (ok ? 0.96 : 0.22)), msg);
        }
      } else if (step.type === 'mill_circle') {
        const turns = this.millSweep / (Math.PI * 2);
        if (turns > 0.3) {
          const w = this.guideCanvas.width, h = this.guideCanvas.height;
          const dev = circleDeviation(this.stroke.map((p) => ({ x: p.x * w, y: p.y * h })), { x: w * 0.5, y: h * 0.5 }, Math.min(w, h) * 0.18);
          const ok = turns >= MILL_MIN && turns <= MILL_MAX && dev <= 0.55;
          const msg = ok ? '塩＆黒胡椒 絶妙な挽き加減！'
            : (turns < MILL_MIN ? '回し足りず薄味に…' : (turns > MILL_MAX ? '回しすぎて塩の雪山に！' : JUDGE_MESSAGES.circleOff));
          this._finishStep(ok, Math.round(step.maxScore * (ok ? 0.96 : 0.22)), msg);
        }
      }
    };
    this.guideCanvas.addEventListener('pointerup', onUp);
    this.guideCanvas.addEventListener('pointercancel', onUp);
  }

  _finishStep(resultVal, pts, msg) {
    this.cookResults[this.stepIdx] = resultVal;
    const isGood = resultVal === true || resultVal === 'ok';
    this.totalScore = Math.min(50000, this.totalScore + pts);
    if (isGood) this.audio?.playStepOK(); else this.audio?.playStepNG();

    this.elFeedback.textContent = t(msg);
    this.elFeedback.className = `mg-feedback show ${isGood ? 'ok' : 'ng'}`;
    this.feedbackTimer = 1.05;

    this.stepIdx++;
    if (this.stepIdx >= COOK_STEPS_10.length) {
      const run = this.rankingRun;
      setTimeout(() => { if (this.active && this.rankingRun === run) this._enterResult(); }, 850);
    } else {
      this._initCurrentStep();
    }
  }

  _initCurrentStep() {
    this.subCount = 0;
    this.fillLevel = 0;
    this.heatDial = 0.48;
    this.heatGoodTime = 0;
    this.heatElapsed = 0;
    this.heatFingerX = 0.48;
    this.heatTargetLow = Math.random() < 0.5;
    this.heatGustTimer = 0;
    this.tossProgress = 0;
    this.millSweep = 0;
    this.millCued = false;
    this.trail = [];
    this.stroke = [];

    this.touchedThisStep = false;
    this.stepIdle = 0;

    this.models.setStepScene(this.stepIdx);
    const step = COOK_STEPS_10[this.stepIdx];
    this.elStepTitle.textContent = t('調理 {0} / {1} ・ {2}', this.stepIdx + 1, COOK_STEPS_10.length, t(step.title));
    this.elHint.textContent = t(step.hint);
    this._refreshRuleChip();
    // The swipe basics were already taught in the butcher game; skip repeating them.
    const skipIntro = step.coach === 'intro' && GuideStore.has('butcher:intro');
    if (step.coach && !skipIntro) this.coach.request(COOK_COACH_CARDS[step.coach], this.stepIdx === 0 ? 0.6 : 1.1);
    this.elProg.style.width = `${(this.stepIdx / COOK_STEPS_10.length) * 100}%`;
  }

  _refreshRuleChip() {
    const step = COOK_STEPS_10[this.stepIdx];
    if (!step || !step.rule) {
      this.elRule.classList.add('hidden');
      return;
    }
    this.elRule.textContent = step.rule === 'count' ? t('あと {0} 回', step.count - this.subCount) : t(step.rule);
    this.elRule.classList.toggle('warn', !!step.ruleWarn);
    this.elRule.classList.remove('hidden');
  }

  _enterResult() {
    if (this.mode !== 'PLAY') return;
    this.mode = 'RESULT';
    this.coach.cancel();
    this.coach.markDone();
    const rank = this.totalScore >= 45000 ? 'S+' : this.totalScore >= 37500 ? 'S' : this.totalScore >= 27500 ? 'A' : this.totalScore >= 17500 ? 'B' : 'C';
    this.audio?.playResultJingle(rank);
    this.models.buildFinalAjillo(this.cookResults);
    this.elTop.classList.add('hidden');
    this.elResScreen.classList.remove('hidden');
    this.guideCanvas.style.pointerEvents = 'none';

    this.elResRank.textContent = rank;
    ResultFXManager.applyCardStyle(this.el.querySelector('#cook-res-card'), this.elResRank, this.el.querySelector('#cook-res-ribbon'), rank);
    ResultFXManager.animateScore(this.elResScore, this.totalScore, 750);
    this.resultFX?.start(rank);
    const comment = getCommentForScore(this.totalScore, 'cooking');
    this.elResComment.textContent = comment;
    this.rankingResult.show({ score: this.totalScore, comment }, finishRankingRun(this.rankingRun, this.totalScore), this.rankingPlayerName);
    this.elResDots.innerHTML = this.cookResults.map((v) => {
      const ok = v === true || v === 'ok';
      return `<span class="mg-dot ${ok ? 'ok' : 'ng'}">${ok ? '○' : '×'}</span>`;
    }).join('');
  }

  start(playerName = '') {
    this.active = true;
    this.fx.clear();
    this.mode = 'PLAY';
    this.rankingPlayerName = playerName;
    this.rankingRun = null;
    this.rankingResult.clear();
    this.stepIdx = 0;
    this.cookResults = [];
    this.totalScore = 0;
    this.models.resetForCooking();

    this.el.classList.remove('hidden');
    this.elTop.classList.remove('hidden');
    this.elResScreen.classList.add('hidden');
    this.guideCanvas.style.pointerEvents = 'auto';
    this._initCurrentStep();
    this.rankingRun = startRankingRun('cooking', playerName);
  }

  hide() {
    this.active = false;
    this.rankingResult.clear();
    this.pointerDown = false;
    this.coach.cancel();
    this.el.classList.add('hidden');
    this.resultFX?.stop();
  }

  _project3D(x, y, z, w, h) {
    this._projVec.set(x, y, z).project(this.camera);
    return { x: (this._projVec.x * 0.5 + 0.5) * w, y: (-this._projVec.y * 0.5 + 0.5) * h };
  }

  // The guide line of the current cut (same points the chevron track is drawn with).
  _cutLine(step, w, h) {
    if (step.id === 'score_arm') {
      const first = this.subCount === 0;
      return {
        a: this._project3D(first ? -1.2 : 1.2, 0.65, -0.35, w, h),
        b: this._project3D(first ? 1.2 : -1.2, 0.65, 0.75, w, h),
        directional: true
      };
    }
    const x = step.type === 'slice_arm' ? -0.90 + this.subCount * 0.45 : (this.subCount === 0 ? -1.05 : (this.subCount === 1 ? 0.0 : 1.05));
    const y = step.type === 'slice_arm' ? 0.65 : 0.55;
    const z0 = step.type === 'slice_arm' ? -0.65 : -0.55;
    // Straight down-cuts: either direction is fine, but the stroke must follow the line.
    return { a: this._project3D(x, y, z0, w, h), b: this._project3D(x, y, 0.95, w, h), directional: false };
  }

  _judgeCut(step) {
    const w = this.guideCanvas.width, h = this.guideCanvas.height;
    const { a, b, directional } = this._cutLine(step, w, h);
    return judgeLine(this.stroke.map((p) => ({ x: p.x * w, y: p.y * h })), { x: a.x, y: a.y }, { x: b.x, y: b.y }, { directional });
  }

  _drawChevronTrack(ctx, x1, y1, x2, y2, label) {
    const pulse = 0.55 + 0.45 * Math.sin(this.time * 7.5);
    const angle = Math.atan2(y2 - y1, x2 - x1);

    ctx.save();
    ctx.strokeStyle = `rgba(92, 225, 255, ${0.42 + 0.35 * pulse})`;
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.setLineDash([]);

    // Pulsing start ring
    ctx.strokeStyle = '#ffe066';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x1, y1, 13 + pulse * 5, 0, Math.PI * 2);
    ctx.stroke();

    // Animated golden chevrons moving along the exact cut line
    for (let k = 0; k < 2; k++) {
      const t = (this.time * 0.9 + k * 0.5) % 1;
      const ax = x1 + (x2 - x1) * t;
      const ay = y1 + (y2 - y1) * t;
      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(angle);
      ctx.fillStyle = '#ffe066';
      ctx.beginPath();
      ctx.moveTo(12, 0); ctx.lineTo(-8, -10); ctx.lineTo(-4, 0); ctx.lineTo(-8, 10);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    if (label) {
      let mx = (x1 + x2) * 0.5;
      const my = Math.min(y1, y2) - 24;
      const px = labelPx(this.guideCanvas.width);
      setGameFont(ctx, px);
      const cw = this.guideCanvas.width;
      const tw = Math.min(cw - 12, ctx.measureText(label).width + 26);
      const th = px + 16;
      // Keep the whole label on screen even when the track starts near an edge.
      mx = Math.max(tw * 0.5 + 6, Math.min(cw - tw * 0.5 - 6, mx));
      ctx.fillStyle = 'rgba(8, 16, 30, 0.9)';
      ctx.beginPath(); ctx.roundRect(mx - tw * 0.5, my - th * 0.5, tw, th, th * 0.5); ctx.fill();
      ctx.strokeStyle = '#ffe066'; ctx.lineWidth = 1.6; ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my, tw - 20);
    }
    ctx.restore();
  }

  _drawGuide2D(w, h) {
    this._drawGuideBody(w, h);
    this.fx.draw(this.gCtx, this._lastDt || 0.016);
    if (this.mode !== 'PLAY' || this.stepIdx >= COOK_STEPS_10.length) return;
    if (this.coach.shouldShowGhost(this.touchedThisStep, this.stepIdle, this.pointerDown)) {
      this._drawGhost(this.gCtx, COOK_STEPS_10[this.stepIdx], w, h);
    }
  }

  // Looping "ghost finger" that shows the exact motion on the real target.
  _drawGhost(ctx, step, w, h) {
    const t = this.time;
    if (step.id === 'score_arm') {
      const a = this.subCount === 0 ? this._project3D(-1.2, 0.65, -0.35, w, h) : this._project3D(1.2, 0.65, -0.35, w, h);
      const b = this.subCount === 0 ? this._project3D(1.2, 0.65, 0.75, w, h) : this._project3D(-1.2, 0.65, 0.75, w, h);
      drawGhostSwipe(ctx, a, b, t);
    } else if (step.type === 'slice_arm') {
      const x = -0.90 + this.subCount * 0.45;
      drawGhostSwipe(ctx, this._project3D(x, 0.65, -0.65, w, h), this._project3D(x, 0.65, 0.95, w, h), t);
    } else if (step.id === 'veggies') {
      const x = this.subCount === 0 ? -1.05 : (this.subCount === 1 ? 0.0 : 1.05);
      drawGhostSwipe(ctx, this._project3D(x, 0.55, -0.55, w, h), this._project3D(x, 0.55, 0.95, w, h), t);
    } else if (step.type === 'multi_tap') {
      drawGhostTap(ctx, this._project3D(0, 0.35, 0.15, w, h), t);
    } else if (step.type === 'swipe_up') {
      drawGhostSwipe(ctx, { x: w * 0.5, y: h * 0.76 }, { x: w * 0.5, y: h * 0.38 }, t, 1.8);
    } else if (step.type === 'hold_fill') {
      drawGhostHold(ctx, { x: w * 0.5, y: h * 0.6 }, t);
    } else if (step.type === 'heat_keep') {
      // Sit on the heat bar itself so the finger visibly drives the yellow dial.
      const bw = Math.min(320, w * 0.80), bx = (w - bw) * 0.5, y = h * 0.76 + 15;
      drawGhostShuttle(ctx, { x: bx + bw * 0.37, y }, { x: bx + bw * 0.57, y }, t);
    } else if (step.type === 'toss_cook') {
      drawGhostShuttle(ctx, this._project3D(-1.1, 0.35, 0.1, w, h), this._project3D(1.1, 0.35, 0.1, w, h), t);
    } else if (step.type === 'mill_circle') {
      drawGhostCircle(ctx, { x: w * 0.5, y: h * 0.5 }, Math.min(w, h) * 0.18, t);
    }
  }

  _drawGuideBody(w, h) {
    if (this.guideCanvas.width !== w || this.guideCanvas.height !== h) {
      this.guideCanvas.width = w;
      this.guideCanvas.height = h;
    }
    const ctx = this.gCtx;
    ctx.clearRect(0, 0, w, h);
    if (this.mode !== 'PLAY' || this.stepIdx >= COOK_STEPS_10.length) return;

    const step = COOK_STEPS_10[this.stepIdx];
    const pulse = 0.55 + 0.45 * Math.sin(this.time * 7.0);

    // Live swipe trail: a blade streak on cutting steps, a soft yellow line otherwise.
    if (this.trail.length > 1 && (step.type === 'multi_cut' || step.type === 'slice_arm')) {
      this.fx.drawBladeTrail(ctx, this.trail.slice(-14).map((p) => ({ x: p.x * w, y: p.y * h })));
    } else if (this.trail.length > 1) {
      ctx.strokeStyle = 'rgba(255, 224, 102, 0.92)';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      this.trail.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x * w, p.y * h);
        else ctx.lineTo(p.x * w, p.y * h);
      });
      ctx.stroke();
    }

    if (step.id === 'score_arm') {
      const p1 = this.subCount === 0
        ? this._project3D(-1.2, 0.65, -0.35, w, h)
        : this._project3D(1.2, 0.65, -0.35, w, h);
      const p2 = this.subCount === 0
        ? this._project3D(1.2, 0.65, 0.75, w, h)
        : this._project3D(-1.2, 0.65, 0.75, w, h);
      this._drawChevronTrack(ctx, p1.x, p1.y, p2.x, p2.y, t('ななめになぞる（あと{0}回）', step.count - this.subCount));
    } else if (step.type === 'slice_arm') {
      const targetX = -0.90 + this.subCount * 0.45;
      const p1 = this._project3D(targetX, 0.65, -0.65, w, h);
      const p2 = this._project3D(targetX, 0.65, 0.95, w, h);
      this._drawChevronTrack(ctx, p1.x, p1.y, p2.x, p2.y, t('縦になぞる（あと{0}切れ）', step.count - this.subCount));
    } else if (step.id === 'veggies') {
      const vx = this.subCount === 0 ? -1.05 : (this.subCount === 1 ? 0.0 : 1.05);
      const vLabel = this.subCount === 0 ? '唐辛子を切る' : (this.subCount === 1 ? 'きのこを切る' : 'トマトを切る');
      const p1 = this._project3D(vx, 0.55, -0.55, w, h);
      const p2 = this._project3D(vx, 0.55, 0.95, w, h);
      this._drawChevronTrack(ctx, p1.x, p1.y, p2.x, p2.y, t(vLabel));
    } else if (step.type === 'multi_tap') {
      // Big tap target: soft filled circle, pulsing ring, a tapping finger, and one
      // dot per tap (filled = done) so "tap here, N more times" reads at a glance.
      const center = this._project3D(0, 0.35, 0.15, w, h);
      const R = Math.min(w, h) * 0.13;
      ctx.fillStyle = `rgba(255, 224, 102, ${0.10 + 0.10 * pulse})`;
      ctx.beginPath(); ctx.arc(center.x, center.y, R, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255, 224, 102, ${0.6 + 0.4 * pulse})`;
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(center.x, center.y, R + pulse * 10, 0, Math.PI * 2); ctx.stroke();
      if (!this.pointerDown) drawGhostTap(ctx, center, this.time);

      const px = labelPx(w);
      drawOutlinedText(ctx, adaptText(t('タップ！（あと{0}回）', step.count - this.subCount)), center.x, center.y - R - px - 8, { size: Math.round(px * 1.15), color: '#ffe066', baseline: 'middle', maxWidth: w - 24 });
      drawOutlinedText(ctx, adaptText(t('画面のどこをタップしてもOK')), center.x, center.y - R - 6, { size: Math.round(px * 0.85), baseline: 'middle', maxWidth: w - 24 });

      const dotR = 9, gap = 28, y = center.y + R + 24;
      for (let i = 0; i < step.count; i++) {
        const x = center.x + (i - (step.count - 1) / 2) * gap;
        ctx.beginPath(); ctx.arc(x, y, dotR, 0, Math.PI * 2);
        if (i < this.subCount) { ctx.fillStyle = '#3de08a'; ctx.fill(); }
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.stroke();
      }
    } else if (step.type === 'swipe_up') {
      this._drawChevronTrack(ctx, w * 0.5, h * 0.76, w * 0.5, h * 0.38, t('上へ一気になぞる'));
    } else if (step.type === 'hold_fill' || step.type === 'toss_cook') {
      if (step.type === 'toss_cook') {
        // Clear horizontal swipe arrows directly over skillet
        const pL = this._project3D(-1.25, 0.35, 0.1, w, h);
        const pR = this._project3D(1.25, 0.35, 0.1, w, h);
        const dir = Math.sin(this.time * 4.5) >= 0;
        this._drawChevronTrack(ctx, dir ? pL.x : pR.x, pL.y, dir ? pR.x : pL.x, pR.y, t('左右に動かして混ぜる'));
      } else if (!this.pointerDown) {
        const pOil = this._project3D(0.5, 0.5, 0, w, h);
        drawOutlinedText(ctx, adaptText(t('画面を長押しして注ぐ')), pOil.x, pOil.y - 3, { size: labelPx(w), color: '#ffe066', baseline: 'middle', maxWidth: w - 24 });
      }

      const bw = Math.min(320, w * 0.80), bh = 30;
      const bx = (w - bw) * 0.5, by = h * 0.76;
      const minOk = step.type === 'hold_fill' ? 0.56 : 0.72;
      const maxOk = step.type === 'hold_fill' ? 0.86 : 1.08;
      const val = Math.min(1.25, step.type === 'hold_fill' ? this.fillLevel : this.tossProgress);
      const inZone = val >= minOk && val <= maxOk;

      ctx.fillStyle = 'rgba(10, 16, 28, 0.92)';
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.fill();

      // Green target zone
      ctx.fillStyle = inZone ? 'rgba(61, 224, 138, 0.82)' : 'rgba(61, 224, 138, 0.45)';
      ctx.fillRect(bx + (minOk / 1.25) * bw, by, ((maxOk - minOk) / 1.25) * bw, bh);

      // Live fill bar
      ctx.fillStyle = val > maxOk ? '#ff4a4a' : (inZone ? '#3de08a' : '#f5b342');
      ctx.fillRect(bx, by + 4, Math.min(bw, (val / 1.25) * bw), bh - 8);

      ctx.strokeStyle = inZone ? '#3de08a' : '#5ce1ff';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.stroke();

      // Crisp Japanese status label above gauge
      const statusColor = inZone ? '#3de08a' : (val > maxOk ? '#ff6b6b' : '#ffffff');
      const statusText = inZone
        ? '★ 今だ！指をはなそう ★'
        : (val > maxOk ? (step.type === 'hold_fill' ? '入れすぎ！溢れる！' : '焼きすぎ！焦げる！')
          : (step.type === 'hold_fill' ? '長押しで注ぐ → 緑で指をはなす' : '左右に動かして加熱 → 緑で指をはなす'));
      drawOutlinedText(ctx, adaptText(t(statusText)), w * 0.5, by - 12, { size: labelPx(w), color: statusColor, maxWidth: w - 20 });
    } else if (step.type === 'heat_keep') {
      const bw = Math.min(320, w * 0.80), bh = 30;
      const bx = (w - bw) * 0.5, by = h * 0.76;
      const inZone = this.heatDial >= 0.32 && this.heatDial <= 0.62;

      ctx.fillStyle = 'rgba(10, 16, 28, 0.92)';
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.fill();
      ctx.fillStyle = inZone ? 'rgba(61, 224, 138, 0.75)' : 'rgba(61, 224, 138, 0.45)';
      ctx.fillRect(bx + 0.32 * bw, by, 0.30 * bw, bh);
      ctx.strokeStyle = '#5ce1ff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.stroke();

      ctx.fillStyle = '#ffe066';
      ctx.beginPath();
      ctx.arc(bx + this.heatDial * bw, by + bh * 0.5, 15, 0, Math.PI * 2);
      ctx.fill();

      drawOutlinedText(ctx, t('弱火キープ：{0}%', Math.min(100, Math.round((this.heatGoodTime / 2.4) * 100))), w * 0.5, by - 12, { size: labelPx(w), color: inZone ? '#3de08a' : '#ffffff', maxWidth: w - 20 });
    } else if (step.type === 'mill_circle') {
      const cx = w * 0.5, cy = h * 0.50, rad = Math.min(w, h) * 0.18;
      const turns = this.millSweep / (Math.PI * 2);
      const inZone = turns >= MILL_MIN && turns <= MILL_MAX;

      ctx.strokeStyle = inZone ? '#3de08a' : `rgba(255, 225, 110, ${0.65 + 0.35 * pulse})`;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();

      // Orbiting arrow showing rotation direction
      const orbitA = this.time * 3.8;
      const ox = cx + Math.cos(orbitA) * rad;
      const oy = cy + Math.sin(orbitA) * rad;
      ctx.fillStyle = '#5ce1ff';
      ctx.beginPath(); ctx.arc(ox, oy, 10, 0, Math.PI * 2); ctx.fill();

      const turnText = inZone ? t('{0}回転 — 今だ！指をはなそう', turns.toFixed(1)) : t('{0} 回転（目標 3.0〜4.0回転）', turns.toFixed(1));
      const px = labelPx(w);
      drawOutlinedText(ctx, adaptText(turnText), cx, cy + rad + 32, { size: inZone ? Math.round(px * 1.2) : px, color: inZone ? '#3de08a' : '#ffffff', baseline: 'middle', maxWidth: w - 20 });

      // Turn gauge 0-5 with the green target (3-4) and a marker, so it is clear when to let go.
      const gw = Math.min(300, w * 0.78), gh = 16;
      const gx = cx - gw * 0.5, gy = cy + rad + 32 + px + 6;
      const at = (v) => gx + Math.min(1, v / 5) * gw;
      ctx.fillStyle = 'rgba(8, 16, 30, 0.92)';
      ctx.beginPath(); ctx.roundRect(gx, gy, gw, gh, 8); ctx.fill();
      ctx.fillStyle = inZone ? 'rgba(61, 224, 138, 0.95)' : 'rgba(61, 224, 138, 0.55)';
      ctx.fillRect(at(MILL_MIN), gy, at(MILL_MAX) - at(MILL_MIN), gh);
      ctx.fillStyle = '#ffe066';
      ctx.fillRect(gx, gy + 4, Math.max(0, at(turns) - gx), gh - 8);
      ctx.strokeStyle = '#5ce1ff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(gx, gy, gw, gh, 8); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(at(turns), gy + gh * 0.5, 9, 0, Math.PI * 2); ctx.fill();
    }
  }

  render(renderer, width, height, dt) {
    if (!this.active) return;
    const safeDt = Math.min(0.05, dt);
    this.time += safeDt;
    this._lastDt = safeDt;
    this.seCooldown = Math.max(0, this.seCooldown - safeDt);

    if (this.feedbackTimer > 0) {
      this.feedbackTimer -= safeDt;
      if (this.feedbackTimer <= 0) this.elFeedback.classList.remove('show');
    }

    const coachHold = this.coach.isBlocking();
    if (this.mode === 'PLAY' && !coachHold && !this.pointerDown) this.stepIdle += safeDt;

    if (this.mode === 'PLAY' && this.stepIdx < COOK_STEPS_10.length && !coachHold) {
      const step = COOK_STEPS_10[this.stepIdx];
      if (step.type === 'hold_fill' && this.pointerDown) {
        this.fillLevel = Math.min(1.25, this.fillLevel + safeDt * 0.55);
        this.models.oilLevel = this.fillLevel;
        this.models.oilBottle.rotation.z = 1.15;
        this.models.isPouring = true;
        if (this.seCooldown <= 0) { this.audio?.playOilPour(); this.seCooldown = 0.22; }
      } else {
        this.models.oilBottle.rotation.z = 0.0;
        this.models.isPouring = false;
      }

      if (step.type === 'heat_keep') {
        this.heatElapsed += safeDt;
        // The flame swings hard between low and high every 0.9-1.4 s. Left alone it only
        // passes through the green zone briefly and the step fails; a finger holding the
        // dial near the green keeps it there, but still feels the flame pushing.
        this.heatGustTimer -= safeDt;
        if (this.heatGustTimer <= 0) {
          this.heatTargetLow = !this.heatTargetLow;
          this.heatTarget = this.heatTargetLow ? 0.05 + Math.random() * 0.17 : 0.72 + Math.random() * 0.26;
          this.heatGustTimer = 0.9 + Math.random() * 0.5;
        }
        const pushRate = (this.pointerDown ? 0.9 : 1.1) * safeDt;
        this.heatDial += Math.max(-pushRate, Math.min(pushRate, this.heatTarget - this.heatDial));
        if (this.pointerDown) this.heatDial += (this.heatFingerX - this.heatDial) * Math.min(1, safeDt * 8);
        this.heatDial = Math.max(0.05, Math.min(1.0, this.heatDial));
        this.models.flameLevel = this.heatDial * 1.25;
        this.models.setLiveGarlicHeat(this.heatDial > 0.62 ? Math.min(1.2, this.models.garlicHeat + safeDt * 0.35) : Math.min(0.72, this.heatGoodTime / 2.4 * 0.72));
        if (this.heatDial >= 0.32 && this.heatDial <= 0.62) {
          this.heatGoodTime += safeDt;
          if (this.seCooldown <= 0) { this.audio?.playSimmer(); this.seCooldown = 0.45; }
        }
        if (this.heatGoodTime >= 2.4) this._finishStep(true, Math.round(step.maxScore * 0.96), 'きつね色の極上ガーリックオイル！');
        else if (this.heatElapsed >= 6.5) this._finishStep(false, Math.round(step.maxScore * 0.22), '強火でニンニクが黒焦げ！');
      } else if (step.type === 'toss_cook') {
        this.models.flameLevel = 0.65;
        this.models.isSimmering = true;
      }
    }

    const aspect = width / Math.max(1, height);
    const portraitZoom = aspect < 0.75 ? 1.32 : 1.0;

    if (this.mode === 'RESULT') {
      const a = this.time * 0.35;
      this.camera.position.set(Math.sin(a) * 4.8 * portraitZoom, 3.6 * portraitZoom, Math.cos(a) * 4.8 * portraitZoom);
      this.camera.lookAt(-0.3, 0.25, 0.15);
    } else if (this.stepIdx <= 3) {
      // Cutting board framing
      this.camera.position.set(this.fx.shakeOffset(), 4.4 * portraitZoom, 3.6 * portraitZoom + this.fx.shakeOffset());
      this.camera.lookAt(0, 0.25, 0.2);
    } else {
      // Skillet framing
      this.camera.position.set(0, 4.6 * portraitZoom, 3.9 * portraitZoom);
      this.camera.lookAt(0, 0.32, 0.05);
    }

    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    this.models.update(safeDt, this.panShakeX, this.millSweep);
    this._drawGuide2D(width, height);

    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, width, height);
    renderer.render(this.scene, this.camera);
  }
}
