import { ResultFXManager } from './ResultFX.js';
import { formatNumber, localizeHtml, t } from '../i18n/runtime.js';
import { getRankingBoardPage, watchRankingFinish } from '../ranking/client.js';
import { rankText } from '../ranking/messages.js';
import { formatPosition, getRankingHref } from '../ranking/share.js';
import { ResultShareImage } from './ResultShareImage.js';

export class ResultRanking {
  constructor(mode, container) {
    this.mode = mode;
    this.result = null;
    this.position = container.querySelector('[data-result-position]');
    this.count = container.querySelector('[data-result-play-count]');
    this.shareButton = container.querySelector('[data-result-share]');
    this.boardRequest = 0;
    this.imageShare = new ResultShareImage(mode, this.shareButton.closest('.mg-res-screen') || container, this.shareButton);
    this.board = document.createElement('section');
    this.board.className = 'result-board';
    this.board.hidden = true;
    this.boardLink = document.createElement('a');
    this.boardLink.className = 'result-board-link';
    this.boardStatus = document.createElement('p');
    this.boardStatus.setAttribute('aria-live', 'polite');
    this.boardRetry = document.createElement('button');
    this.boardRetry.type = 'button';
    this.boardRetry.addEventListener('click', () => {
      if (this.result) void this.refreshBoard(this.result);
    });
    this.boardRows = document.createElement('ol');
    this.boardRows.tabIndex = 0;
    this.boardRows.setAttribute('role', 'list');
    this.board.append(this.boardLink, this.boardStatus, this.boardRetry, this.boardRows);
    (this.shareButton.parentElement || container).append(this.board);
    this.shareButton.addEventListener('click', () => {
      if (this.result && !this.shareButton.disabled) this.imageShare.share();
    });
  }

  show(result, statistics, playerName) {
    this.stopWatchingFinish?.();
    const current = { ...result };
    this.result = current;
    this.imageShare.begin(current);
    this.position.textContent = rankText('resultPending');
    this.count.textContent = '';
    this.shareButton.disabled = true;
    this.board.hidden = false;
    this.boardLink.href = getRankingHref(this.mode);
    this.boardLink.textContent = rankText('ranking');
    this.boardRetry.textContent = rankText('retry');
    this.boardRows.setAttribute('aria-label', rankText('ranking'));
    void this.refreshBoard(current);

    let confirmed = false;
    const update = (stats) => {
      if (this.result !== current || confirmed) return;
      if (stats) {
        confirmed = true;
        void this.refreshBoard(current);
      }
      current.rankPosition = stats?.rank;
      current.playCount = stats?.play_count;
      if (Number.isSafeInteger(current.rankPosition) && Number.isSafeInteger(current.playCount)) {
        const position = formatPosition(current.rankPosition, current.playCount);
        this.position.textContent = rankText('resultPosition', { position });
      } else {
        this.position.textContent = rankText(playerName ? 'resultUnavailable' : 'resultAnonymous');
      }
      if (Number.isSafeInteger(current.playCount)) {
        this.count.textContent = rankText('resultPlayCount', { count: current.playCount });
      }
      this.imageShare.prepare(current);
      this.shareButton.disabled = false;
    };
    this.stopWatchingFinish = watchRankingFinish(statistics, update);
    Promise.resolve(statistics).then(update, () => update(null));
  }

  async refreshBoard(result) {
    const request = ++this.boardRequest;
    const active = () => this.result === result && this.boardRequest === request;
    this.boardStatus.textContent = rankText('rankingPending');
    this.boardRetry.hidden = true;
    this.boardRows.hidden = true;
    this.boardRows.replaceChildren();
    try {
      const page = await getRankingBoardPage(this.mode, 0, 30);
      if (!active()) return;
      const rows = page.records.slice(0, 30).map(record => {
        const row = document.createElement('li');
        for (const value of [formatNumber(record.rank), record.display_name, formatNumber(record.score)]) {
          const cell = document.createElement('span');
          cell.textContent = value;
          row.append(cell);
        }
        return row;
      });
      this.boardRows.replaceChildren(...rows);
      this.boardRows.hidden = rows.length === 0;
      this.boardStatus.textContent = rows.length ? '' : rankText('empty');
    } catch {
      if (!active()) return;
      this.boardStatus.textContent = rankText('loadError');
      this.boardRetry.hidden = false;
    }
  }

  clear() {
    this.imageShare.clear();
    ++this.boardRequest;
    this.board.hidden = true;
    this.boardRows.replaceChildren();
    this.stopWatchingFinish?.();
    this.stopWatchingFinish = null;
    this.result = null;
  }
}

export class FlowMenuManager {
  constructor(rootContainer, callbacks = {}, audio = null, resultFX = null) {
    this.root = rootContainer;
    this.callbacks = callbacks;
    this.audio = audio;
    this.resultFX = resultFX;
    this._injectStyles();
    this._buildDOM();
    this._bindEvents();
  }

  _injectStyles() {
    if (document.getElementById('flow-menu-styles')) return;
    const style = document.createElement('style');
    style.id = 'flow-menu-styles';
    style.textContent = `
      #fishing-result-ui {
        position: fixed; inset: 0; z-index: 43; pointer-events: none;
        display: flex; flex-direction: column; justify-content: space-between;
        padding: 54px 12px 14px;
        font-family: "Hiragino Maru Gothic ProN", "Rounded Mplus 1c", -apple-system, sans-serif;
      }
      #fishing-result-ui.hidden { display: none !important; }
      .fr-header-row {
        display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;
      }
      .fr-topleft {
        max-width: min(305px, 76vw);
        background: rgba(4, 14, 28, 0.84);
        border: 1px solid rgba(92, 225, 255, 0.45);
        border-radius: 12px;
        padding: 9px 11px;
        backdrop-filter: blur(8px);
        color: #eef6ff;
      }
      .fr-rank-row { display: flex; align-items: baseline; gap: 8px; }
      .fr-rank { font-size: clamp(24px, 6.5vw, 34px); font-weight: 900; color: #ffd454; line-height: 1; }
      .fr-score { font-size: clamp(16px, 4.5vw, 22px); font-weight: 900; color: #7ce8ff; }
      .fr-stats {
        margin-top: 5px;
        display: grid; grid-template-columns: repeat(3, auto); gap: 4px 10px;
        font-size: clamp(12px, 3.2vw, 15px); font-weight: 900; color: #ffffff;
      }
      .fr-stat-lbl { display: block; font-size: 9px; font-weight: 600; color: #8cb8d8; }
      .result-ranking {
        display: flex; flex-wrap: wrap; gap: 3px 12px; margin-top: 6px;
        color: #a8e3ff; font-size: 12px; font-weight: 750; line-height: 1.35;
      }
      .result-ranking span:empty { display: none; }
      .result-board {
        grid-column: 1 / -1; min-width: 0; color: #eef6ff;
        background: #08182e; padding: 6px 10px; border-radius: 10px;
      }
      .result-board[hidden], .result-board [hidden], .result-board p:empty { display: none !important; }
      .result-board-link {
        display: inline-grid; place-items: center; min-height: 44px;
        color: #bfe8ff; font-weight: 750;
      }
      .result-board p { margin: 2px 0; font-size: 12px; }
      .result-board button { min-height: 44px; }
      .result-board ol {
        list-style: none; padding: 0; margin: 0; overflow: auto;
        max-height: min(122px, 16vh); max-height: min(122px, 16dvh);
        touch-action: pan-y; overscroll-behavior: contain;
      }
      .result-board li {
        display: grid; grid-template-columns: 2.4em minmax(0, 1fr) auto;
        gap: 8px; padding: 4px 0; font-size: 12px;
      }
      .result-board li span:nth-child(2) { overflow-wrap: anywhere; }
      [data-result-share]:disabled { opacity: 0.55; cursor: wait; }
      .fr-class {
        margin-top: 4px; font-size: 12px; font-weight: 900; letter-spacing: 0.04em;
        color: #ffe7a3; text-shadow: 0 0 8px rgba(255, 190, 60, 0.7);
      }
      .fr-class[hidden] { display: none; }
      .fr-comment {
        margin-top: 6px; font-size: 11px; line-height: 1.38; color: #e2f2ff;
        border-top: 1px solid rgba(92, 225, 255, 0.22); padding-top: 5px;
      }
      .fr-footer {
        pointer-events: auto;
        width: min(440px, 100%); margin: 0 auto;
        display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
      }
      .flow-btn {
        min-height: 44px; padding: 10px; border-radius: 10px; border: 1px solid rgba(120, 215, 255, 0.5);
        background: linear-gradient(135deg, #1672b8, #22aedc); color: #fff;
        font-size: 14px; font-weight: 800; cursor: pointer; font-family: inherit; text-decoration: none;
      }
      a.flow-btn { display: grid; place-items: center; }
      .flow-btn.x-share { background: linear-gradient(135deg, #111418, #262c35); border-color: rgba(255,255,255,0.35); }
      .flow-btn.sub { background: rgba(14, 34, 58, 0.92); border-color: rgba(92, 225, 255, 0.35); }

      #flow-menu-modal {
        position: fixed; inset: 0; z-index: 46;
        background: rgba(2, 8, 18, 0.84); backdrop-filter: blur(8px);
        display: flex; align-items: center; justify-content: center; padding: 16px;
        pointer-events: auto;
      }
      #flow-menu-modal.hidden { display: none !important; }
      .flow-menu-card {
        width: min(400px, 100%); background: #07162b;
        max-height: 100%; overflow: auto; touch-action: pan-y;
        border: 1px solid rgba(92, 225, 255, 0.42); border-radius: 16px;
        padding: 22px 20px; text-align: center; box-shadow: 0 22px 60px rgba(0, 0, 0, 0.72);
      }
      .flow-menu-title { font-size: 18px; font-weight: 900; color: #f4faff; margin-bottom: 14px; }
      .flow-menu-stack { display: flex; flex-direction: column; gap: 10px; }
      @media (min-width: 600px) and (max-height: 530px) {
        #fishing-result-ui { padding-top: 42px; }
        .flow-menu-card { width: min(540px, 100%); padding: 14px; }
        .flow-menu-stack { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
    `;
    document.head.appendChild(style);
  }

  _buildDOM() {
    this.elResultUI = document.createElement('div');
    this.elResultUI.id = 'fishing-result-ui';
    this.elResultUI.className = 'hidden';
    this.elResultUI.innerHTML = localizeHtml(`
      <div class="fr-header-row">
        <div class="fr-topleft" id="fr-card">
          <div class="res-tier-ribbon" id="fr-ribbon">RESULT</div>
          <div class="fr-rank-row">
            <span class="fr-rank" id="fr-rank">S</span>
            <span class="fr-score" id="fr-score">38,500 点</span>
          </div>
          <div class="fr-stats">
            <div><span class="fr-stat-lbl">全長</span><span id="fr-len">12 m</span></div>
            <div><span class="fr-stat-lbl">重さ</span><span id="fr-wt">540 kg</span></div>
            <div><span class="fr-stat-lbl">時間</span><span id="fr-time">68 秒</span></div>
          </div>
          <div class="result-ranking" aria-live="polite">
            <span data-result-position></span><span data-result-play-count></span>
          </div>
          <div class="fr-class" id="fr-class" hidden></div>
          <div class="fr-comment" id="fr-comment">--</div>
        </div>
      </div>
      <div class="fr-footer">
        <button type="button" class="flow-btn x-share" id="fr-btn-x" data-result-share>Xにシェア</button>
        <button type="button" class="flow-btn" id="fr-btn-next">次へ</button>
      </div>
    `);
    this.root.appendChild(this.elResultUI);
    this.fishingRanking = new ResultRanking('fishing', this.elResultUI);

    this.elMenuModal = document.createElement('div');
    this.elMenuModal.id = 'flow-menu-modal';
    this.elMenuModal.className = 'hidden';
    this.elMenuModal.innerHTML = `
      <div class="flow-menu-card">
        <div class="flow-menu-title" id="flow-menu-title"></div>
        <div class="flow-menu-stack" id="flow-menu-stack"></div>
      </div>
    `;
    this.root.appendChild(this.elMenuModal);
  }

  _bindEvents() {
    this.elResultUI.querySelector('#fr-btn-next').addEventListener('click', () => {
      this.hideFishingResult();
      this.showPostFishingMenu();
    });
  }

  showFishingResult(result, statistics, playerName) {
    const rankEl = this.elResultUI.querySelector('#fr-rank');
    const scoreEl = this.elResultUI.querySelector('#fr-score');
    const cardEl = this.elResultUI.querySelector('#fr-card');
    const ribbonEl = this.elResultUI.querySelector('#fr-ribbon');
    rankEl.textContent = result.rank;
    this.elResultUI.querySelector('#fr-len').textContent = `${formatNumber(result.lengthMeters)} m`;
    this.elResultUI.querySelector('#fr-wt').textContent = `${formatNumber(result.weightKg)} kg`;
    this.elResultUI.querySelector('#fr-time').textContent = t('{0} 秒', formatNumber(Math.round(result.elapsedTime)));
    this.elResultUI.querySelector('#fr-comment').textContent = result.comment;
    // 31m-50m: show the size class (ヌシ級 / 超巨大級 / 伝説の深海神 ...).
    const classEl = this.elResultUI.querySelector('#fr-class');
    classEl.hidden = !result.colossalClass;
    classEl.textContent = result.colossalClass ? `◆ ${t(result.colossalClass)} ◆` : '';
    this.elResultUI.classList.remove('hidden');
    this.fishingRanking.show(result, statistics, playerName);

    ResultFXManager.applyCardStyle(cardEl, rankEl, ribbonEl, result.rank);
    ResultFXManager.animateScore(scoreEl, result.score, 750);
    if (result.lengthMeters >= 31) this.audio?.playColossalFanfare(result.lengthMeters, result.rank);
    else this.audio?.playResultJingle(result.rank);
    this.resultFX?.start(result.rank, { lengthMeters: result.lengthMeters });
  }

  hideFishingResult() {
    this.elResultUI.classList.add('hidden');
    this.fishingRanking.clear();
    this.resultFX?.stop();
  }

  _openMenu(title, items) {
    const titleEl = this.elMenuModal.querySelector('#flow-menu-title');
    const stackEl = this.elMenuModal.querySelector('#flow-menu-stack');
    titleEl.textContent = title;
    stackEl.replaceChildren();

    items.forEach((item) => {
      const control = document.createElement(item.href ? 'a' : 'button');
      control.className = `flow-btn ${item.primary ? '' : 'sub'}`;
      control.textContent = item.label;
      if (item.href) {
        control.href = item.href;
        control.target = '_blank';
        control.rel = 'noopener';
      } else {
        control.type = 'button';
        control.addEventListener('click', () => {
          this.hideMenu();
          item.action();
        });
      }
      stackEl.appendChild(control);
    });
    this.elMenuModal.classList.remove('hidden');
  }

  showPostFishingMenu() {
    this._openMenu(t('釣り上げ完了！次はどうする？'), [
      { label: t('ダイオウイカを解体する'), primary: true, action: () => this.callbacks.onStartButcher?.() },
      { label: t('再ゲーム'), action: () => this.callbacks.onReplayFishing?.() },
      { label: t('ホーム'), action: () => this.callbacks.onGoHome?.() },
      { label: rankText('ranking'), href: getRankingHref() }
    ]);
  }

  showPostButcherMenu() {
    this._openMenu(t('解体完了！次はどうする？'), [
      { label: t('ダイオウイカを調理する（アヒージョ）'), primary: true, action: () => this.callbacks.onStartCooking?.() },
      { label: t('ダイオウイカを釣りにいく'), action: () => this.callbacks.onReplayFishing?.() },
      { label: t('ホーム'), action: () => this.callbacks.onGoHome?.() },
      { label: rankText('ranking'), href: getRankingHref('butcher') }
    ]);
  }

  hideMenu() {
    this.elMenuModal.classList.add('hidden');
  }
}
