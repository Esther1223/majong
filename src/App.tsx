import React, { startTransition, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Copy,
  History,
  LoaderCircle,
  Plus,
  RotateCcw,
  Settings,
  Share2,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { createClient, isSupabaseConfigured, ROOM_TABLE } from './lib/supabase';

type WinningType = 'discard' | 'self-draw' | 'draw';

interface Player {
  id: number;
  name: string;
  points: number;
}

interface GameSettings {
  baseTai: number;
  taiValue: number;
  initialPoints: number;
  drawReadyPenalty: number;
}

interface RoundSettlement {
  playerId: number;
  delta: number;
}

interface RoundRecord {
  id: string;
  type: WinningType;
  winnerId: number | null;
  loserId: number | null;
  dealerIndexBeforeRound: number;
  consecutiveWinsBeforeRound: number;
  tai: number;
  multiplier: number;
  note: string;
  readyPlayerIds: number[];
  settlements: RoundSettlement[];
  timestamp: number;
}

interface GameState {
  players: Player[];
  settings: GameSettings;
  rounds: RoundRecord[];
  currentDealerIndex: number;
  consecutiveWins: number;
  updatedAt: number;
}

interface RoomRow {
  room_code: string;
  state: GameState;
  updated_at?: string;
}

interface RoomUpsertPayload extends RoomRow {
  updated_at: string;
}

const LOCAL_ROOM_KEY = 'mahjong-room-code';
const POSITIONS = ['東', '南', '西', '北'];
const playerSeatClasses = [
  'lg:col-start-2 lg:row-start-1',
  'lg:col-start-3 lg:row-start-2',
  'lg:col-start-2 lg:row-start-3',
  'lg:col-start-1 lg:row-start-2',
];

const defaultPlayers = ['A家', 'B家', 'C家', 'D家'];

const defaultState: GameState = {
  players: defaultPlayers.map((name, index) => ({
    id: index,
    name,
    points: 1000,
  })),
  settings: {
    baseTai: 1,
    taiValue: 10,
    initialPoints: 1000,
    drawReadyPenalty: 0,
  },
  rounds: [],
  currentDealerIndex: 0,
  consecutiveWins: 0,
  updatedAt: Date.now(),
};

function createFreshState(settings = defaultState.settings): GameState {
  return {
    players: defaultPlayers.map((name, index) => ({
      id: index,
      name,
      points: settings.initialPoints,
    })),
    settings: { ...settings },
    rounds: [],
    currentDealerIndex: 0,
    consecutiveWins: 0,
    updatedAt: Date.now(),
  };
}

function sanitizeState(candidate: Partial<GameState> | null | undefined): GameState {
  if (!candidate) {
    return createFreshState();
  }

  const settings = candidate.settings ?? defaultState.settings;
  const initialPoints = toNonNegativeNumber(settings.initialPoints, 1000);

  const players = Array.isArray(candidate.players) ? candidate.players : defaultState.players;
  return {
    players: [0, 1, 2, 3].map((index) => {
      const player = players[index];
      return {
        id: index,
        name: typeof player?.name === 'string' && player.name.trim() ? player.name.trim() : defaultPlayers[index],
        points: toNumber(player?.points, initialPoints),
      };
    }),
    settings: {
      baseTai: toNonNegativeNumber(settings.baseTai, 1),
      taiValue: toPositiveNumber(settings.taiValue, 10),
      initialPoints,
      drawReadyPenalty: toNonNegativeNumber(settings.drawReadyPenalty, 0),
    },
    rounds: Array.isArray(candidate.rounds) ? candidate.rounds.slice(0, 200) : [],
    currentDealerIndex: normalizeIndex(candidate.currentDealerIndex, 0),
    consecutiveWins: toNonNegativeNumber(candidate.consecutiveWins, 0),
    updatedAt: toPositiveNumber(candidate.updatedAt, Date.now()),
  };
}

function formatNumber(value: number) {
  return new Intl.NumberFormat('zh-TW').format(value);
}

function formatDelta(value: number) {
  if (value > 0) {
    return `+${formatNumber(value)}`;
  }
  return formatNumber(value);
}

function toNumber(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toNonNegativeNumber(value: unknown, fallback: number) {
  const parsed = toNumber(value, fallback);
  return parsed >= 0 ? parsed : fallback;
}

function toPositiveNumber(value: unknown, fallback: number) {
  const parsed = toNumber(value, fallback);
  return parsed > 0 ? parsed : fallback;
}

function normalizeIndex(value: unknown, fallback: number) {
  const parsed = Math.trunc(toNumber(value, fallback));
  return parsed >= 0 && parsed <= 3 ? parsed : fallback;
}

function getDealerBonusTai(isDealerWinner: boolean, consecutiveWins: number) {
  if (!isDealerWinner) {
    return 0;
  }
  return 1 + consecutiveWins * 2;
}

function getNextDealerIndex(currentDealerIndex: number) {
  return (currentDealerIndex + 1) % 4;
}

function buildRoundSummary(round: RoundRecord, players: Player[]) {
  if (round.type === 'draw') {
    const readyNames =
      round.readyPlayerIds.length > 0
        ? round.readyPlayerIds.map((id) => players[id]?.name ?? `玩家 ${id + 1}`).join('、')
        : '未勾選';
    return `流局｜聽牌：${readyNames}`;
  }

  const winner = round.winnerId !== null ? players[round.winnerId]?.name ?? '未知玩家' : '未知玩家';
  if (round.type === 'self-draw') {
    return `${winner} 自摸 ${round.tai} 台`;
  }

  const loser = round.loserId !== null ? players[round.loserId]?.name ?? '未知玩家' : '未知玩家';
  return `${loser} 放槍給 ${winner}｜${round.tai} 台`;
}

async function upsertRoomState(roomCode: string, state: GameState) {
  const supabase = createClient();
  if (!supabase) {
    throw new Error('Supabase 尚未設定');
  }

  const payload: RoomUpsertPayload = {
    room_code: roomCode,
    state,
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase
    .from(ROOM_TABLE as never)
    .upsert(payload as never, { onConflict: 'room_code' });

  if (error) {
    throw error;
  }
}

async function fetchRoomState(roomCode: string) {
  const supabase = createClient();
  if (!supabase) {
    throw new Error('Supabase 尚未設定');
  }

  const { data, error } = await supabase
    .from(ROOM_TABLE as never)
    .select('room_code, state, updated_at')
    .eq('room_code', roomCode)
    .maybeSingle<RoomRow>();

  if (error) {
    throw error;
  }

  return data ?? null;
}

export default function App() {
  const [gameState, setGameState] = useState<GameState>(createFreshState());
  const [roomCode, setRoomCode] = useState<string>(() => localStorage.getItem(LOCAL_ROOM_KEY) ?? '');
  const [roomInput, setRoomInput] = useState('');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAddRoundOpen, setIsAddRoundOpen] = useState(false);
  const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [statusMessage, setStatusMessage] = useState('請先建立或加入房間');
  const [errorMessage, setErrorMessage] = useState('');
  const [pendingSync, setPendingSync] = useState(false);

  const activeDealer = gameState.players[gameState.currentDealerIndex];
  const supabaseReady = isSupabaseConfigured();

  useEffect(() => {
    if (!roomCode || !supabaseReady) {
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      return;
    }

    const channel = supabase
      .channel(`room:${roomCode}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: ROOM_TABLE,
          filter: `room_code=eq.${roomCode}`,
        },
        (payload) => {
          const nextState = sanitizeState((payload.new as RoomRow | undefined)?.state);
          if (!nextState) {
            return;
          }

          startTransition(() => {
            setGameState((currentState) => {
              if (nextState.updatedAt <= currentState.updatedAt) {
                return currentState;
              }
              return nextState;
            });
            setIsConnected(true);
            setStatusMessage('已連線，其他裝置更新會同步顯示');
          });
        },
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          setIsConnected(true);
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [roomCode, supabaseReady]);

  async function loadRoom(nextRoomCode: string, createIfMissing: boolean) {
    if (!supabaseReady) {
      setErrorMessage('請先設定 Supabase 環境變數，才能使用多人同步。');
      return;
    }

    const normalizedRoomCode = nextRoomCode.trim().toUpperCase();
    if (!normalizedRoomCode) {
      setErrorMessage('請輸入房間代碼。');
      return;
    }

    setIsBusy(true);
    setErrorMessage('');

    try {
      const room = await fetchRoomState(normalizedRoomCode);
      if (!room && !createIfMissing) {
        setErrorMessage('找不到這個房間，請確認代碼或先建立房間。');
        return;
      }

      if (!room && createIfMissing) {
        const freshState = createFreshState();
        await upsertRoomState(normalizedRoomCode, freshState);
        setGameState(freshState);
      } else if (room?.state) {
        setGameState(sanitizeState(room.state));
      }

      localStorage.setItem(LOCAL_ROOM_KEY, normalizedRoomCode);
      setRoomCode(normalizedRoomCode);
      setStatusMessage(createIfMissing && !room ? '房間已建立，現在可以分享給其他人' : '已加入同步房間');
      setIsRoomModalOpen(false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '房間連線失敗');
    } finally {
      setIsBusy(false);
    }
  }

  async function syncState(nextState: GameState, successMessage: string) {
    if (!roomCode) {
      setErrorMessage('請先建立或加入房間。');
      return;
    }

    setPendingSync(true);
    setErrorMessage('');

    try {
      await upsertRoomState(roomCode, nextState);
      setGameState(nextState);
      setStatusMessage(successMessage);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '同步失敗');
    } finally {
      setPendingSync(false);
    }
  }

  async function handleResetGame() {
    if (!window.confirm('要清空這個房間目前的積分與歷史紀錄嗎？')) {
      return;
    }

    const nextState = {
      ...createFreshState(gameState.settings),
      players: gameState.players.map((player, index) => ({
        ...player,
        points: gameState.settings.initialPoints,
        name: player.name,
        id: index,
      })),
    };

    await syncState(nextState, '已重設整個牌局');
  }

  async function handleSaveSettings(nextSettings: GameSettings, nextNames: string[]) {
    const sanitizedSettings = {
      baseTai: toNonNegativeNumber(nextSettings.baseTai, gameState.settings.baseTai),
      taiValue: toPositiveNumber(nextSettings.taiValue, gameState.settings.taiValue),
      initialPoints: toNonNegativeNumber(nextSettings.initialPoints, gameState.settings.initialPoints),
      drawReadyPenalty: toNonNegativeNumber(nextSettings.drawReadyPenalty, gameState.settings.drawReadyPenalty),
    };

    const nextState: GameState = {
      players: nextNames.map((name, index) => ({
        id: index,
        name: name.trim() || defaultPlayers[index],
        points: sanitizedSettings.initialPoints,
      })),
      settings: sanitizedSettings,
      rounds: [],
      currentDealerIndex: 0,
      consecutiveWins: 0,
      updatedAt: Date.now(),
    };

    await syncState(nextState, '設定已更新並同步');
    setIsSettingsOpen(false);
  }

  async function handleAddRound(input: {
    type: WinningType;
    winnerId: number | null;
    loserId: number | null;
    tai: number;
    multiplier: number;
    note: string;
    readyPlayerIds: number[];
  }) {
    const { type, winnerId, loserId, tai, multiplier, note, readyPlayerIds } = input;
    const settlements: RoundSettlement[] = gameState.players.map((player) => ({
      playerId: player.id,
      delta: 0,
    }));

    const dealerIndexBeforeRound = gameState.currentDealerIndex;
    const consecutiveWinsBeforeRound = gameState.consecutiveWins;
    const baseUnit = gameState.settings.baseTai;
    const pointUnit = gameState.settings.taiValue;
    let nextDealerIndex = dealerIndexBeforeRound;
    let nextConsecutiveWins = consecutiveWinsBeforeRound;

    if (type === 'draw') {
      const notReadyPlayerIds = gameState.players
        .map((player) => player.id)
        .filter((id) => !readyPlayerIds.includes(id));

      if (
        gameState.settings.drawReadyPenalty > 0 &&
        readyPlayerIds.length > 0 &&
        notReadyPlayerIds.length > 0
      ) {
        notReadyPlayerIds.forEach((payerId) => {
          readyPlayerIds.forEach((receiverId) => {
            settlements[payerId].delta -= gameState.settings.drawReadyPenalty;
            settlements[receiverId].delta += gameState.settings.drawReadyPenalty;
          });
        });
      }

      nextConsecutiveWins += 1;
    } else if (winnerId !== null) {
      const dealerBonusTai = getDealerBonusTai(winnerId === dealerIndexBeforeRound, consecutiveWinsBeforeRound);
      const amount = (baseUnit + tai + dealerBonusTai) * pointUnit * multiplier;

      if (type === 'self-draw') {
        gameState.players.forEach((player) => {
          if (player.id === winnerId) {
            return;
          }
          settlements[player.id].delta -= amount;
          settlements[winnerId].delta += amount;
        });
      }

      if (type === 'discard' && loserId !== null) {
        settlements[loserId].delta -= amount;
        settlements[winnerId].delta += amount;
      }

      if (winnerId === dealerIndexBeforeRound) {
        nextConsecutiveWins += 1;
      } else {
        nextDealerIndex = getNextDealerIndex(dealerIndexBeforeRound);
        nextConsecutiveWins = 0;
      }
    }

    const nextPlayers = gameState.players.map((player) => ({
      ...player,
      points: player.points + settlements[player.id].delta,
    }));

    const nextRound: RoundRecord = {
      id: crypto.randomUUID(),
      type,
      winnerId,
      loserId,
      dealerIndexBeforeRound,
      consecutiveWinsBeforeRound,
      tai,
      multiplier,
      note: note.trim(),
      readyPlayerIds,
      settlements,
      timestamp: Date.now(),
    };

    const nextState: GameState = {
      ...gameState,
      players: nextPlayers,
      rounds: [nextRound, ...gameState.rounds].slice(0, 200),
      currentDealerIndex: nextDealerIndex,
      consecutiveWins: nextConsecutiveWins,
      updatedAt: Date.now(),
    };

    await syncState(nextState, '本局已同步到所有裝置');
    setIsAddRoundOpen(false);
  }

  const summaryCards = useMemo(() => {
    return gameState.players.map((player, index) => {
      const isDealer = index === gameState.currentDealerIndex;
      const dealerTai = getDealerBonusTai(isDealer, gameState.consecutiveWins);
      return {
        ...player,
        position: POSITIONS[index],
        isDealer,
        meta: isDealer
          ? `莊家 ${dealerTai} 台`
          : `目前閒家`,
      };
    });
  }, [gameState]);

  return (
    <div className="min-h-screen bg-[linear-gradient(180deg,#fffaf8_0%,#f6fbff_100%)] text-slate-800">
      <div className="mx-auto flex min-h-screen max-w-6xl flex-col px-4 pb-12 pt-6 sm:px-6 lg:px-8">
        <header className="mb-6 rounded-[28px] border border-white/60 bg-white/80 p-4 shadow-[0_18px_45px_rgba(148,163,184,0.15)] backdrop-blur">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="mb-1 text-xs font-black uppercase tracking-[0.24em] text-pink-500">Mahjong Sync</p>
              <h1 className="font-serif text-4xl font-black text-slate-900">同步麻將積分板</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
                同一個房間代碼可以讓多台手機同步看同一局。資料寫進 Supabase，GitHub Pages 只負責前端畫面。
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setIsRoomModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 shadow-sm transition hover:border-pink-300 hover:text-pink-600"
              >
                <Share2 className="h-4 w-4" />
                {roomCode ? `房間 ${roomCode}` : '建立 / 加入房間'}
              </button>
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                disabled={!roomCode}
                className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 shadow-sm transition enabled:hover:border-cyan-300 enabled:hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Settings className="h-4 w-4" />
                設定
              </button>
              <button
                type="button"
                onClick={handleResetGame}
                disabled={!roomCode || pendingSync}
                className="inline-flex items-center gap-2 rounded-full border border-rose-200 bg-white px-4 py-3 text-sm font-bold text-rose-500 shadow-sm transition enabled:hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4" />
                重設
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
            <StatusPill
              icon={isConnected ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}
              tone={isConnected ? 'green' : 'slate'}
              label={isConnected ? '即時同步中' : '尚未同步'}
            />
            <StatusPill icon={<Users className="h-4 w-4" />} tone="pink" label={roomCode || '未加入房間'} />
            <StatusPill
              icon={pendingSync ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <AlertCircle className="h-4 w-4" />}
              tone={pendingSync ? 'cyan' : 'amber'}
              label={pendingSync ? '同步中...' : statusMessage}
            />
          </div>

          {!supabaseReady && (
            <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              目前還沒設定 `VITE_SUPABASE_URL` 與 `VITE_SUPABASE_ANON_KEY`，多人同步還不能用。
            </div>
          )}

          {errorMessage && (
            <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {errorMessage}
            </div>
          )}
        </header>

        <main className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(340px,0.9fr)]">
          <section className="rounded-[32px] border border-white/70 bg-white/70 p-4 shadow-[0_20px_55px_rgba(148,163,184,0.14)] backdrop-blur">
            <div className="mb-4 flex items-center justify-between px-2">
              <div>
                <p className="text-xs font-black uppercase tracking-[0.24em] text-cyan-600">Table</p>
                <h2 className="font-serif text-2xl font-black text-slate-900">目前牌桌</h2>
              </div>
              <div className="rounded-full bg-slate-900 px-4 py-2 text-sm font-black text-white">
                第 {gameState.rounds.length + 1} 局
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-[minmax(110px,1fr)_minmax(150px,180px)_minmax(110px,1fr)] lg:grid-rows-[minmax(130px,1fr)_minmax(130px,1fr)_minmax(130px,1fr)]">
              {summaryCards.map((player, index) => (
                <article
                  key={player.id}
                  className={`rounded-[28px] border bg-white px-4 py-4 shadow-sm ${
                    player.isDealer
                      ? 'border-pink-300 ring-4 ring-pink-100'
                      : 'border-slate-200'
                  } ${playerSeatClasses[index]}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-slate-500">{player.position}家</p>
                      <h3 className="mt-1 text-2xl font-black text-slate-900">{player.name}</h3>
                    </div>
                    <span className="rounded-full bg-cyan-50 px-3 py-1 text-xs font-black text-cyan-700">
                      {player.position}
                    </span>
                  </div>
                  <p className="mt-5 font-mono text-5xl font-black tracking-tight text-slate-900">
                    {formatNumber(player.points)}
                  </p>
                  <p className="mt-2 text-sm font-semibold text-slate-500">{player.meta}</p>
                </article>
              ))}

              <article className="rounded-[32px] border border-cyan-200 bg-[linear-gradient(135deg,#e0fbff_0%,#fef6ff_100%)] p-5 text-center shadow-sm lg:col-start-2 lg:row-start-2">
                <div className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-[22px] bg-white text-3xl shadow-sm">
                  🀄
                </div>
                <p className="text-xs font-black uppercase tracking-[0.24em] text-slate-500">Current Dealer</p>
                <h3 className="mt-2 font-serif text-3xl font-black text-slate-900">{activeDealer?.name ?? '未設定'}</h3>
                <p className="mt-2 text-sm font-bold text-slate-600">
                  莊家加台 {getDealerBonusTai(true, gameState.consecutiveWins)} 台
                </p>
                <p className="mt-1 text-sm text-slate-500">連 {gameState.consecutiveWins} 莊</p>
              </article>
            </div>

            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setIsAddRoundOpen(true)}
                disabled={!roomCode || pendingSync}
                className="inline-flex items-center gap-2 rounded-full bg-slate-900 px-5 py-3 text-sm font-black text-white shadow-lg transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                記錄本局
              </button>
              {roomCode && (
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(roomCode);
                    setStatusMessage('房間代碼已複製');
                  }}
                  className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 shadow-sm transition hover:border-slate-300"
                >
                  <Copy className="h-4 w-4" />
                  複製房號
                </button>
              )}
            </div>
          </section>

          <section className="rounded-[32px] border border-white/70 bg-white/80 p-4 shadow-[0_20px_55px_rgba(148,163,184,0.14)] backdrop-blur">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-black uppercase tracking-[0.24em] text-pink-500">History</p>
                <h2 className="font-serif text-2xl font-black text-slate-900">對局紀錄</h2>
              </div>
              <div className="rounded-full bg-slate-100 px-3 py-1 text-xs font-black text-slate-600">
                {gameState.rounds.length} 局
              </div>
            </div>

            {gameState.rounds.length === 0 ? (
              <div className="rounded-[28px] border border-dashed border-slate-200 bg-slate-50 px-6 py-10 text-center text-sm font-medium text-slate-500">
                還沒有紀錄，先建立房間，然後按「記錄本局」。
              </div>
            ) : (
              <div className="space-y-3">
                {gameState.rounds.map((round, index) => (
                  <article
                    key={round.id}
                    className="rounded-[24px] border border-slate-200 bg-white px-4 py-4 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-black uppercase tracking-[0.24em] text-slate-400">
                          第 {gameState.rounds.length - index} 局
                        </p>
                        <h3 className="mt-1 text-lg font-black text-slate-900">
                          {buildRoundSummary(round, gameState.players)}
                        </h3>
                      </div>
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-black ${
                          round.type === 'self-draw'
                            ? 'bg-emerald-100 text-emerald-700'
                            : round.type === 'discard'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {round.type === 'self-draw' ? '自摸' : round.type === 'discard' ? '放槍' : '流局'}
                      </span>
                    </div>

                    {round.note && <p className="mt-2 text-sm text-slate-500">備註：{round.note}</p>}

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      {round.settlements.map((settlement) => (
                        <div
                          key={`${round.id}-${settlement.playerId}`}
                          className="rounded-2xl bg-slate-50 px-3 py-3 text-sm"
                        >
                          <p className="font-bold text-slate-600">
                            {gameState.players[settlement.playerId]?.name ?? `玩家 ${settlement.playerId + 1}`}
                          </p>
                          <p
                            className={`mt-1 font-mono text-lg font-black ${
                              settlement.delta > 0
                                ? 'text-emerald-600'
                                : settlement.delta < 0
                                  ? 'text-rose-600'
                                  : 'text-slate-400'
                            }`}
                          >
                            {formatDelta(settlement.delta)}
                          </p>
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </main>
      </div>

      <AnimatePresence>
        {isRoomModalOpen && (
          <RoomModal
            roomInput={roomInput}
            setRoomInput={setRoomInput}
            isBusy={isBusy}
            onClose={() => setIsRoomModalOpen(false)}
            onJoin={() => loadRoom(roomInput, false)}
            onCreate={async () => {
              const generated = roomInput.trim() || Math.random().toString(36).slice(2, 8).toUpperCase();
              setRoomInput(generated);
              await loadRoom(generated, true);
            }}
          />
        )}

        {isSettingsOpen && (
          <SettingsModal
            state={gameState}
            onClose={() => setIsSettingsOpen(false)}
            onSave={handleSaveSettings}
            isSaving={pendingSync}
          />
        )}

        {isAddRoundOpen && (
          <AddRoundModal
            state={gameState}
            onClose={() => setIsAddRoundOpen(false)}
            onSave={handleAddRound}
            isSaving={pendingSync}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function StatusPill({
  icon,
  label,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  tone: 'green' | 'pink' | 'amber' | 'slate' | 'cyan';
}) {
  const toneClass = {
    green: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    pink: 'bg-pink-50 text-pink-700 border-pink-100',
    amber: 'bg-amber-50 text-amber-700 border-amber-100',
    slate: 'bg-slate-100 text-slate-700 border-slate-200',
    cyan: 'bg-cyan-50 text-cyan-700 border-cyan-100',
  }[tone];

  return (
    <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-2 ${toneClass}`}>
      {icon}
      <span className="font-bold">{label}</span>
    </span>
  );
}

function ModalShell({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 16, scale: 0.98 }}
        transition={{ type: 'spring', duration: 0.35 }}
        className="w-full max-w-lg rounded-[32px] border border-white/70 bg-white p-6 shadow-[0_30px_80px_rgba(15,23,42,0.22)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.24em] text-pink-500">{subtitle}</p>
            <h2 className="mt-1 font-serif text-3xl font-black text-slate-900">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:border-slate-300 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </motion.div>
    </motion.div>
  );
}

function RoomModal({
  roomInput,
  setRoomInput,
  isBusy,
  onClose,
  onJoin,
  onCreate,
}: {
  roomInput: string;
  setRoomInput: (value: string) => void;
  isBusy: boolean;
  onClose: () => void;
  onJoin: () => void;
  onCreate: () => void;
}) {
  return (
    <ModalShell title="房間同步" subtitle="Room" onClose={onClose}>
      <div className="space-y-4">
        <div>
          <label className="mb-2 block text-sm font-black text-slate-600">房間代碼</label>
          <input
            value={roomInput}
            onChange={(event) => setRoomInput(event.target.value.toUpperCase())}
            placeholder="例如 ABC123"
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4 text-lg font-black uppercase tracking-[0.2em] text-slate-900 outline-none transition focus:border-cyan-300 focus:bg-white"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={onCreate}
            disabled={isBusy}
            className="rounded-2xl bg-slate-900 px-4 py-4 text-sm font-black text-white shadow-lg transition hover:bg-slate-800 disabled:opacity-50"
          >
            {isBusy ? '建立中...' : '建立房間'}
          </button>
          <button
            type="button"
            onClick={onJoin}
            disabled={isBusy}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-4 text-sm font-black text-slate-700 transition hover:border-cyan-300 hover:text-cyan-700 disabled:opacity-50"
          >
            {isBusy ? '連線中...' : '加入房間'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function SettingsModal({
  state,
  onClose,
  onSave,
  isSaving,
}: {
  state: GameState;
  onClose: () => void;
  onSave: (settings: GameSettings, names: string[]) => Promise<void>;
  isSaving: boolean;
}) {
  const [settings, setSettings] = useState(state.settings);
  const [names, setNames] = useState(state.players.map((player) => player.name));

  return (
    <ModalShell title="基本設定" subtitle="Settings" onClose={onClose}>
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="底台">
            <input
              type="number"
              min="0"
              value={settings.baseTai}
              onChange={(event) => setSettings((current) => ({ ...current, baseTai: Number(event.target.value) || 0 }))}
              className="input-base"
            />
          </Field>
          <Field label="每台幾點">
            <input
              type="number"
              min="1"
              value={settings.taiValue}
              onChange={(event) => setSettings((current) => ({ ...current, taiValue: Number(event.target.value) || 1 }))}
              className="input-base"
            />
          </Field>
          <Field label="初始點數">
            <input
              type="number"
              min="0"
              value={settings.initialPoints}
              onChange={(event) =>
                setSettings((current) => ({ ...current, initialPoints: Number(event.target.value) || 0 }))
              }
              className="input-base"
            />
          </Field>
          <Field label="流局聽牌罰點">
            <input
              type="number"
              min="0"
              value={settings.drawReadyPenalty}
              onChange={(event) =>
                setSettings((current) => ({ ...current, drawReadyPenalty: Number(event.target.value) || 0 }))
              }
              className="input-base"
            />
          </Field>
        </div>

        <div className="space-y-3">
          <p className="text-sm font-black text-slate-600">玩家名稱</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {names.map((name, index) => (
              <div key={index}>
                <Field label={`${POSITIONS[index]}家`}>
                  <input
                    value={name}
                    onChange={(event) => {
                      const next = [...names];
                      next[index] = event.target.value;
                      setNames(next);
                    }}
                    className="input-base"
                  />
                </Field>
              </div>
            ))}
          </div>
        </div>

        <p className="rounded-2xl bg-cyan-50 px-4 py-3 text-sm leading-6 text-cyan-800">
          莊家加台規則：莊家 1 台，連 1 拉 1 為 3 台，連 2 拉 2 為 5 台。
        </p>

        <button
          type="button"
          onClick={() => void onSave(settings, names)}
          disabled={isSaving}
          className="w-full rounded-2xl bg-slate-900 px-4 py-4 text-sm font-black text-white shadow-lg transition hover:bg-slate-800 disabled:opacity-50"
        >
          {isSaving ? '同步中...' : '儲存並重開牌局'}
        </button>
      </div>
    </ModalShell>
  );
}

function AddRoundModal({
  state,
  onClose,
  onSave,
  isSaving,
}: {
  state: GameState;
  onClose: () => void;
  onSave: (input: {
    type: WinningType;
    winnerId: number | null;
    loserId: number | null;
    tai: number;
    multiplier: number;
    note: string;
    readyPlayerIds: number[];
  }) => Promise<void>;
  isSaving: boolean;
}) {
  const [type, setType] = useState<WinningType>('discard');
  const [winnerId, setWinnerId] = useState<number | null>(state.currentDealerIndex);
  const [loserId, setLoserId] = useState<number | null>(null);
  const [tai, setTai] = useState(1);
  const [multiplier, setMultiplier] = useState(1);
  const [note, setNote] = useState('');
  const [readyPlayerIds, setReadyPlayerIds] = useState<number[]>([]);

  function toggleReadyPlayer(playerId: number) {
    setReadyPlayerIds((current) =>
      current.includes(playerId) ? current.filter((id) => id !== playerId) : [...current, playerId],
    );
  }

  async function handleSubmit() {
    if (type !== 'draw' && winnerId === null) {
      window.alert('請先選胡牌者。');
      return;
    }

    if (type === 'discard' && loserId === null) {
      window.alert('請先選放槍者。');
      return;
    }

    if (type === 'discard' && winnerId === loserId) {
      window.alert('胡牌者不能和放槍者是同一人。');
      return;
    }

    await onSave({
      type,
      winnerId,
      loserId,
      tai,
      multiplier,
      note,
      readyPlayerIds,
    });
  }

  return (
    <ModalShell title="記錄本局" subtitle="Round" onClose={onClose}>
      <div className="space-y-5">
        <div className="grid grid-cols-3 gap-2 rounded-2xl bg-slate-100 p-1">
          {(['discard', 'self-draw', 'draw'] as WinningType[]).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setType(value)}
              className={`rounded-2xl px-3 py-3 text-sm font-black transition ${
                type === value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              {value === 'discard' ? '放槍' : value === 'self-draw' ? '自摸' : '流局'}
            </button>
          ))}
        </div>

        {type !== 'draw' && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectorGroup
                label="胡牌者"
                players={state.players}
                currentValue={winnerId}
                onSelect={setWinnerId}
                dealerIndex={state.currentDealerIndex}
              />
              {type === 'discard' && (
                <SelectorGroup
                  label="放槍者"
                  players={state.players}
                  currentValue={loserId}
                  onSelect={setLoserId}
                  dealerIndex={state.currentDealerIndex}
                  disabledPlayerId={winnerId}
                />
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="幾台">
                <input
                  type="number"
                  min="0"
                  value={tai}
                  onChange={(event) => setTai(Number(event.target.value) || 0)}
                  className="input-base"
                />
              </Field>
              <Field label="幾倍">
                <input
                  type="number"
                  min="1"
                  value={multiplier}
                  onChange={(event) => setMultiplier(Number(event.target.value) || 1)}
                  className="input-base"
                />
              </Field>
            </div>
          </>
        )}

        {type === 'draw' && (
          <div className="space-y-3">
            <p className="text-sm font-black text-slate-600">流局時有聽牌的人</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {state.players.map((player) => {
                const selected = readyPlayerIds.includes(player.id);
                return (
                  <button
                    key={player.id}
                    type="button"
                    onClick={() => toggleReadyPlayer(player.id)}
                    className={`rounded-2xl border px-4 py-3 text-left transition ${
                      selected
                        ? 'border-cyan-300 bg-cyan-50 text-cyan-800'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <p className="font-black">{player.name}</p>
                    <p className="text-xs font-bold text-slate-500">{POSITIONS[player.id]}家</p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <Field label="備註">
          <textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            placeholder="例如：門清、海底、自摸、搶槓"
            className="input-base resize-none"
          />
        </Field>

        <div className="rounded-2xl bg-pink-50 px-4 py-3 text-sm leading-6 text-pink-700">
          目前莊家是 <span className="font-black">{state.players[state.currentDealerIndex]?.name}</span>，
          莊家加台為{' '}
          <span className="font-black">{getDealerBonusTai(true, state.consecutiveWins)} 台</span>。
        </div>

        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={isSaving}
          className="w-full rounded-2xl bg-slate-900 px-4 py-4 text-sm font-black text-white shadow-lg transition hover:bg-slate-800 disabled:opacity-50"
        >
          {isSaving ? '同步中...' : '送出並同步'}
        </button>
      </div>
    </ModalShell>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-black text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function SelectorGroup({
  label,
  players,
  currentValue,
  onSelect,
  dealerIndex,
  disabledPlayerId,
}: {
  label: string;
  players: Player[];
  currentValue: number | null;
  onSelect: (id: number) => void;
  dealerIndex: number;
  disabledPlayerId?: number | null;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-black text-slate-600">{label}</p>
      <div className="grid gap-2">
        {players.map((player) => {
          const selected = currentValue === player.id;
          const disabled = disabledPlayerId === player.id;
          return (
            <button
              key={player.id}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(player.id)}
              className={`rounded-2xl border px-4 py-3 text-left transition ${
                selected
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-700'
              } ${disabled ? 'cursor-not-allowed opacity-40' : 'hover:border-slate-300'}`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-black">{player.name}</span>
                <span className="text-xs font-black">{player.id === dealerIndex ? '莊家' : POSITIONS[player.id]}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
