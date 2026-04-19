/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Copy,
  History,
  LoaderCircle,
  Plus,
  RotateCcw,
  Settings,
  Share2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { createClient, isSupabaseConfigured, ROOM_TABLE } from './lib/supabase';

type WinningType = 'discard' | 'self-draw' | 'draw';

interface Player {
  id: number;
  name: string;
  points: number;
}

interface RoundRecord {
  id: string;
  dealerIndex: number;
  consecutiveWins: number;
  winnerId: number | null;
  loserId: number | null;
  type: WinningType;
  basePoints: number;
  multiplier: number;
  settlements: { playerId: number; delta: number }[];
  timestamp: number;
}

interface GameSettings {
  baseValue: number;
  pointValue: number;
  initialPoints: number;
}

interface RoomState {
  players: Player[];
  settings: GameSettings;
  rounds: RoundRecord[];
  currentDealerIndex: number;
  consecutiveWins: number;
  updatedAt: number;
}

interface RoomRow {
  room_code: string;
  state: RoomState;
  updated_at?: string;
}

const POSITIONS = ['東', '南', '西', '北'];
const LOCAL_ROOM_KEY = 'mahjong-room-code';

function createDefaultState(): RoomState {
  return {
    players: [
      { id: 0, name: '玩家一', points: 1000 },
      { id: 1, name: '玩家二', points: 1000 },
      { id: 2, name: '玩家三', points: 1000 },
      { id: 3, name: '玩家四', points: 1000 },
    ],
    settings: {
      baseValue: 20,
      pointValue: 10,
      initialPoints: 1000,
    },
    rounds: [],
    currentDealerIndex: 0,
    consecutiveWins: 0,
    updatedAt: Date.now(),
  };
}

function sanitizeState(input?: Partial<RoomState> | null): RoomState {
  const fallback = createDefaultState();
  if (!input) {
    return fallback;
  }

  const settings = input.settings ?? fallback.settings;
  const initialPoints =
    typeof settings.initialPoints === 'number' && Number.isFinite(settings.initialPoints)
      ? settings.initialPoints
      : fallback.settings.initialPoints;
  const players = Array.isArray(input.players) ? input.players : fallback.players;

  return {
    players: [0, 1, 2, 3].map((index) => ({
      id: index,
      name: players[index]?.name?.trim?.() || fallback.players[index].name,
      points:
        typeof players[index]?.points === 'number' && Number.isFinite(players[index].points)
          ? players[index].points
          : initialPoints,
    })),
    settings: {
      baseValue:
        typeof settings.baseValue === 'number' && Number.isFinite(settings.baseValue)
          ? settings.baseValue
          : fallback.settings.baseValue,
      pointValue:
        typeof settings.pointValue === 'number' && Number.isFinite(settings.pointValue)
          ? settings.pointValue
          : fallback.settings.pointValue,
      initialPoints,
    },
    rounds: Array.isArray(input.rounds) ? input.rounds : [],
    currentDealerIndex:
      typeof input.currentDealerIndex === 'number' &&
      input.currentDealerIndex >= 0 &&
      input.currentDealerIndex <= 3
        ? input.currentDealerIndex
        : 0,
    consecutiveWins:
      typeof input.consecutiveWins === 'number' && Number.isFinite(input.consecutiveWins)
        ? input.consecutiveWins
        : 0,
    updatedAt:
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
        ? input.updatedAt
        : Date.now(),
  };
}

function formatPoints(value: number) {
  return new Intl.NumberFormat('zh-TW').format(value);
}

function calculateDealerExtra(consecutiveWins: number) {
  return 1 + 2 * consecutiveWins;
}

export default function App() {
  const [gameState, setGameState] = useState<RoomState>(createDefaultState);
  const [roomCode, setRoomCode] = useState(() => localStorage.getItem(LOCAL_ROOM_KEY) ?? '');
  const [roomInput, setRoomInput] = useState('');
  const [isRoomOpen, setIsRoomOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAddRoundOpen, setIsAddRoundOpen] = useState(false);
  const [editingRound, setEditingRound] = useState<RoundRecord | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isLoadingRoom, setIsLoadingRoom] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState('請先建立或加入房間');
  const [errorMessage, setErrorMessage] = useState('');

  const players = gameState.players;
  const settings = gameState.settings;
  const rounds = gameState.rounds;
  const currentDealerIndex = gameState.currentDealerIndex;
  const consecutiveWins = gameState.consecutiveWins;

  const rebuildStateFromRounds = (roundList: RoundRecord[]) => {
    let nextPlayers = players.map((player) => ({
      id: player.id,
      name: player.name,
      points: settings.initialPoints,
    }));
    let nextDealerIndex = 0;
    let nextConsecutiveWins = 0;

    const chronologicalRounds = [...roundList].reverse();
    const rebuiltChronologicalRounds = chronologicalRounds.map((round) => {
      const settlements = [0, 1, 2, 3].map((playerId) => ({ playerId, delta: 0 }));
      const dealerExtraPts = calculateDealerExtra(nextConsecutiveWins);

      if (round.type === 'draw') {
        nextConsecutiveWins += 1;
      } else if (round.winnerId !== null) {
        if (round.type === 'self-draw') {
          let totalWin = 0;
          nextPlayers.forEach((player) => {
            if (player.id === round.winnerId) {
              return;
            }

            let roundPts = round.basePoints;
            if (round.winnerId === nextDealerIndex || player.id === nextDealerIndex) {
              roundPts += dealerExtraPts;
            }

            const amount = (settings.baseValue + roundPts * settings.pointValue) * round.multiplier;
            settlements[player.id].delta -= amount;
            totalWin += amount;
          });

          settlements[round.winnerId].delta += totalWin;

          if (round.winnerId === nextDealerIndex) {
            nextConsecutiveWins += 1;
          } else {
            nextDealerIndex = (nextDealerIndex + 1) % 4;
            nextConsecutiveWins = 0;
          }
        } else if (round.type === 'discard' && round.loserId !== null) {
          let roundPts = round.basePoints;
          if (round.winnerId === nextDealerIndex || round.loserId === nextDealerIndex) {
            roundPts += dealerExtraPts;
          }

          const amount = (settings.baseValue + roundPts * settings.pointValue) * round.multiplier;
          settlements[round.loserId].delta -= amount;
          settlements[round.winnerId].delta += amount;

          if (round.winnerId === nextDealerIndex) {
            nextConsecutiveWins += 1;
          } else {
            nextDealerIndex = (nextDealerIndex + 1) % 4;
            nextConsecutiveWins = 0;
          }
        }
      }

      nextPlayers = nextPlayers.map((player) => ({
        ...player,
        points: player.points + settlements[player.id].delta,
      }));

      return {
        ...round,
        dealerIndex: round.type === 'draw' || round.winnerId === null ? round.dealerIndex : round.dealerIndex,
        consecutiveWins: round.consecutiveWins,
        settlements,
      };
    });

    let replayPlayers = players.map((player) => ({
      id: player.id,
      name: player.name,
      points: settings.initialPoints,
    }));
    let replayDealerIndex = 0;
    let replayConsecutiveWins = 0;

    const correctedChronologicalRounds = chronologicalRounds.map((round) => {
      const settlements = [0, 1, 2, 3].map((playerId) => ({ playerId, delta: 0 }));
      const dealerIndexBeforeRound = replayDealerIndex;
      const consecutiveWinsBeforeRound = replayConsecutiveWins;
      const dealerExtraPts = calculateDealerExtra(replayConsecutiveWins);

      if (round.type === 'draw') {
        replayConsecutiveWins += 1;
      } else if (round.winnerId !== null) {
        if (round.type === 'self-draw') {
          let totalWin = 0;
          replayPlayers.forEach((player) => {
            if (player.id === round.winnerId) {
              return;
            }

            let roundPts = round.basePoints;
            if (round.winnerId === replayDealerIndex || player.id === replayDealerIndex) {
              roundPts += dealerExtraPts;
            }

            const amount = (settings.baseValue + roundPts * settings.pointValue) * round.multiplier;
            settlements[player.id].delta -= amount;
            totalWin += amount;
          });
          settlements[round.winnerId].delta += totalWin;

          if (round.winnerId === replayDealerIndex) {
            replayConsecutiveWins += 1;
          } else {
            replayDealerIndex = (replayDealerIndex + 1) % 4;
            replayConsecutiveWins = 0;
          }
        } else if (round.type === 'discard' && round.loserId !== null) {
          let roundPts = round.basePoints;
          if (round.winnerId === replayDealerIndex || round.loserId === replayDealerIndex) {
            roundPts += dealerExtraPts;
          }

          const amount = (settings.baseValue + roundPts * settings.pointValue) * round.multiplier;
          settlements[round.loserId].delta -= amount;
          settlements[round.winnerId].delta += amount;

          if (round.winnerId === replayDealerIndex) {
            replayConsecutiveWins += 1;
          } else {
            replayDealerIndex = (replayDealerIndex + 1) % 4;
            replayConsecutiveWins = 0;
          }
        }
      }

      replayPlayers = replayPlayers.map((player) => ({
        ...player,
        points: player.points + settlements[player.id].delta,
      }));

      return {
        ...round,
        dealerIndex: dealerIndexBeforeRound,
        consecutiveWins: consecutiveWinsBeforeRound,
        settlements,
      };
    });

    return {
      players: replayPlayers,
      rounds: correctedChronologicalRounds.reverse(),
      currentDealerIndex: replayDealerIndex,
      consecutiveWins: replayConsecutiveWins,
    };
  };

  const fetchRoomState = async (code: string) => {
    const supabase = createClient();
    if (!supabase) {
      return null;
    }

    const { data, error } = await supabase
      .from(ROOM_TABLE as never)
      .select('room_code, state, updated_at')
      .eq('room_code', code)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return (data as RoomRow | null) ?? null;
  };

  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured()) {
      setIsConnected(false);
      return;
    }

    let cancelled = false;
    const hydrate = async () => {
      try {
        const room = await fetchRoomState(roomCode);
        if (!room || cancelled) {
          return;
        }

        const next = sanitizeState(room.state);
        setGameState((current) => (next.updatedAt > current.updatedAt ? next : current));
        setIsConnected(true);
        setStatusMessage('已連回房間');
      } catch (error) {
        if (!cancelled) {
          setErrorMessage(error instanceof Error ? error.message : '重新連線失敗');
          setIsConnected(false);
        }
      }
    };

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured()) {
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
          const next = sanitizeState((payload.new as RoomRow | undefined)?.state);
          setGameState((current) => (next.updatedAt > current.updatedAt ? next : current));
          setIsConnected(true);
          setStatusMessage('已同步最新資料');
        },
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          setIsConnected(true);
          setStatusMessage('即時同步中');
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode || !isSupabaseConfigured()) {
      return;
    }

    const timer = window.setInterval(async () => {
      try {
        const room = await fetchRoomState(roomCode);
        if (!room) {
          return;
        }

        const next = sanitizeState(room.state);
        setGameState((current) => (next.updatedAt > current.updatedAt ? next : current));
        setIsConnected(true);
      } catch {
        setIsConnected(false);
      }
    }, 1200);

    return () => {
      window.clearInterval(timer);
    };
  }, [roomCode]);

  const saveRoomState = async (nextState: RoomState, successText: string) => {
    if (!roomCode) {
      setErrorMessage('請先建立或加入房間');
      return false;
    }

    const supabase = createClient();
    if (!supabase) {
      setErrorMessage('尚未設定 Supabase');
      return false;
    }

    setIsSaving(true);
    setErrorMessage('');

    const payload = {
      room_code: roomCode,
      state: { ...nextState, updatedAt: Date.now() },
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase.from(ROOM_TABLE as never).upsert(payload as never, {
      onConflict: 'room_code',
    });

    setIsSaving(false);

    if (error) {
      setErrorMessage(error.message);
      return false;
    }

    localStorage.setItem(LOCAL_ROOM_KEY, roomCode);
    setGameState(payload.state);
    setIsConnected(true);
    setStatusMessage(successText);
    return true;
  };

  const joinOrCreateRoom = async (mode: 'join' | 'create') => {
    const code = roomInput.trim().toUpperCase();
    if (!code) {
      setErrorMessage('請輸入房間代碼');
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      setErrorMessage('尚未設定 Supabase');
      return;
    }

    setIsLoadingRoom(true);
    setErrorMessage('');

    try {
      const room = await fetchRoomState(code);

      if (!room && mode === 'join') {
        setErrorMessage('找不到這個房間');
        setIsLoadingRoom(false);
        return;
      }

      if (!room && mode === 'create') {
        const freshState = createDefaultState();
        const { error } = await supabase.from(ROOM_TABLE as never).upsert(
          {
            room_code: code,
            state: freshState,
            updated_at: new Date().toISOString(),
          } as never,
          { onConflict: 'room_code' },
        );

        if (error) {
          setErrorMessage(error.message);
          setIsLoadingRoom(false);
          return;
        }

        setGameState(freshState);
      } else if (room?.state) {
        setGameState(sanitizeState(room.state));
      }

      localStorage.setItem(LOCAL_ROOM_KEY, code);
      setRoomCode(code);
      setRoomInput(code);
      setIsConnected(true);
      setStatusMessage(mode === 'create' ? '房間已建立' : '已加入房間');
      setIsRoomOpen(false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '房間連線失敗');
    } finally {
      setIsLoadingRoom(false);
    }
  };

  const resetGame = async () => {
    if (!confirm('確定要重開一局嗎？所有台數紀錄將會清除。')) {
      return;
    }

    const nextState: RoomState = {
      players: players.map((player) => ({
        ...player,
        points: settings.initialPoints,
      })),
      settings,
      rounds: [],
      currentDealerIndex: 0,
      consecutiveWins: 0,
      updatedAt: Date.now(),
    };

    await saveRoomState(nextState, '已重開本局');
  };

  const updateSettings = async (newSettings: GameSettings, newPlayers: Player[]) => {
    const nextState: RoomState = {
      players: newPlayers.map((player, index) => ({
        id: index,
        name: player.name || `玩家${index + 1}`,
        points: newSettings.initialPoints,
      })),
      settings: newSettings,
      rounds: [],
      currentDealerIndex: 0,
      consecutiveWins: 0,
      updatedAt: Date.now(),
    };

    const ok = await saveRoomState(nextState, '設定已更新');
    if (ok) {
      setIsSettingsOpen(false);
    }
  };

  const addRound = async (
    winnerId: number | null,
    loserId: number | null,
    type: WinningType,
    pts: number,
    mult: number,
  ) => {
    const settlements = [0, 1, 2, 3].map((playerId) => ({ playerId, delta: 0 }));
    let nextDealerIndex = currentDealerIndex;
    let nextConsecutiveWins = consecutiveWins;
    const dealerExtraPts = calculateDealerExtra(consecutiveWins);

    if (type === 'draw') {
      nextConsecutiveWins += 1;
    } else if (winnerId !== null) {
      if (type === 'self-draw') {
        let totalWin = 0;
        players.forEach((player) => {
          if (player.id === winnerId) {
            return;
          }

          let roundPts = pts;
          if (winnerId === currentDealerIndex || player.id === currentDealerIndex) {
            roundPts += dealerExtraPts;
          }

          const amount = (settings.baseValue + roundPts * settings.pointValue) * mult;
          settlements[player.id].delta -= amount;
          totalWin += amount;
        });
        settlements[winnerId].delta += totalWin;

        if (winnerId === currentDealerIndex) {
          nextConsecutiveWins += 1;
        } else {
          nextDealerIndex = (currentDealerIndex + 1) % 4;
          nextConsecutiveWins = 0;
        }
      } else if (type === 'discard' && loserId !== null) {
        let roundPts = pts;
        if (winnerId === currentDealerIndex || loserId === currentDealerIndex) {
          roundPts += dealerExtraPts;
        }

        const amount = (settings.baseValue + roundPts * settings.pointValue) * mult;
        settlements[loserId].delta -= amount;
        settlements[winnerId].delta += amount;

        if (winnerId === currentDealerIndex) {
          nextConsecutiveWins += 1;
        } else {
          nextDealerIndex = (currentDealerIndex + 1) % 4;
          nextConsecutiveWins = 0;
        }
      }
    }

    const nextRound: RoundRecord = {
      id: crypto.randomUUID(),
      dealerIndex: currentDealerIndex,
      consecutiveWins,
      winnerId,
      loserId,
      type,
      basePoints: pts,
      multiplier: mult,
      settlements,
      timestamp: Date.now(),
    };

    const nextState: RoomState = {
      players: players.map((player) => ({
        ...player,
        points: player.points + settlements[player.id].delta,
      })),
      settings,
      rounds: [nextRound, ...rounds],
      currentDealerIndex: nextDealerIndex,
      consecutiveWins: nextConsecutiveWins,
      updatedAt: Date.now(),
    };

    const ok = await saveRoomState(nextState, '已同步本局結果');
    if (ok) {
      setIsAddRoundOpen(false);
    }
  };

  const editRound = async (
    roundId: string,
    winnerId: number | null,
    loserId: number | null,
    type: WinningType,
    pts: number,
    mult: number,
  ) => {
    const nextRounds = rounds.map((round) =>
      round.id === roundId
        ? {
            ...round,
            winnerId,
            loserId,
            type,
            basePoints: pts,
            multiplier: mult,
          }
        : round,
    );

    const rebuilt = rebuildStateFromRounds(nextRounds);
    const nextState: RoomState = {
      players: rebuilt.players,
      settings,
      rounds: rebuilt.rounds,
      currentDealerIndex: rebuilt.currentDealerIndex,
      consecutiveWins: rebuilt.consecutiveWins,
      updatedAt: Date.now(),
    };

    const ok = await saveRoomState(nextState, '已更新戰績');
    if (ok) {
      setEditingRound(null);
    }
  };

  return (
    <div className="min-h-screen bg-natural-bg text-natural-text font-sans selection:bg-natural-blue/30">
      <header className="fixed top-0 left-0 right-0 z-40 flex h-16 items-center justify-between border-b border-natural-border bg-white/80 px-4 shadow-sm backdrop-blur-md">
        <div className="flex items-center gap-2">
          <div className="flex h-10 w-10 rotate-3 items-center justify-center rounded-xl bg-natural-green text-white shadow-lg transition-transform hover:rotate-0">
            <span className="font-serif text-xl font-bold">中</span>
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-natural-deep-green">麻將計分板</h1>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-natural-text/50">
              Taiwan Mahjong Scorer
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsRoomOpen(true)}
            className="rounded-full p-2 transition-colors active:scale-95 hover:bg-natural-bg"
            title="房間同步"
          >
            <Share2 className="h-5 w-5 text-natural-text" />
          </button>
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="rounded-full p-2 transition-colors active:scale-95 hover:bg-natural-bg"
            title="遊戲設定"
          >
            <Settings className="h-6 w-6 text-natural-text" />
          </button>
          <button
            onClick={resetGame}
            disabled={!roomCode || isSaving}
            className="rounded-full p-2 transition-colors active:scale-95 hover:bg-natural-bg disabled:opacity-50"
            title="重置遊戲"
          >
            <RotateCcw className="h-5 w-5 text-red-400" />
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 pb-24 pt-24">
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <div className="rounded-full bg-white px-4 py-2 text-xs font-black text-natural-text shadow-sm">
            {roomCode ? `房間 ${roomCode}` : '尚未加入房間'}
          </div>
          <div className="rounded-full bg-white px-4 py-2 text-xs font-bold text-natural-text/70 shadow-sm">
            {isConnected ? (
              <span className="inline-flex items-center gap-2 text-natural-green">
                <Wifi className="h-3.5 w-3.5" />
                即時同步中
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 text-natural-text/60">
                <WifiOff className="h-3.5 w-3.5" />
                尚未同步
              </span>
            )}
          </div>
          {roomCode && (
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(roomCode);
                setStatusMessage('房間代碼已複製');
              }}
              className="rounded-full bg-white px-4 py-2 text-xs font-bold text-natural-text shadow-sm hover:bg-natural-bg"
            >
              <span className="inline-flex items-center gap-2">
                <Copy className="h-3.5 w-3.5" />
                複製房號
              </span>
            </button>
          )}
        </div>

        {(statusMessage || errorMessage) && (
          <div
            className={`mb-5 rounded-2xl border px-4 py-3 text-sm ${
              errorMessage
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-natural-blue/20 bg-natural-blue/10 text-natural-text'
            }`}
          >
            {errorMessage || statusMessage}
          </div>
        )}

        <section className="relative mx-auto mb-16 flex aspect-square w-full max-w-[360px] items-center justify-center sm:max-w-[500px] sm:aspect-[4/3]">
          <div className="absolute inset-0 m-6 flex flex-col items-center justify-center overflow-hidden rounded-[60px] border-[6px] border-natural-border bg-natural-green shadow-2xl sm:m-16 sm:rounded-[120px] sm:border-[12px]">
            <div className="absolute inset-0 bg-[radial-gradient(circle,white_1px,transparent_1px)] bg-[length:24px_24px] opacity-10"></div>

            <div className="relative z-10 p-4 text-center text-white">
              <div className="mb-1 text-[8px] font-black uppercase tracking-widest opacity-70 sm:text-[10px]">
                Current Dealer
              </div>
              <div className="inline-block border-y border-white/20 px-3 py-1 font-serif text-lg font-black tracking-widest sm:px-4 sm:py-2 sm:text-2xl">
                {players[currentDealerIndex].name}
              </div>
              <div className="mt-2">
                <div className="inline-block rounded-full bg-white/15 px-3 py-1 text-[10px] font-black tracking-wide text-white shadow-sm sm:px-4 sm:text-xs">
                  連 {consecutiveWins}
                </div>
              </div>
              <div className="pointer-events-none absolute left-2 top-2 select-none font-serif text-4xl text-white/5 sm:text-6xl">
                發
              </div>
              <div className="pointer-events-none absolute bottom-2 right-2 select-none font-serif text-4xl text-white/5 sm:text-6xl">
                白
              </div>
            </div>
          </div>

          {players.map((player, idx) => {
            const posClass = [
              'bottom-[-20px] left-1/2 -translate-x-1/2 flex-col-reverse',
              'right-[-10px] top-1/2 -translate-y-1/2 flex-row',
              'top-[-20px] left-1/2 -translate-x-1/2 flex-col',
              'left-[-10px] top-1/2 -translate-y-1/2 flex-row-reverse',
            ][idx];

            const isCurrentDealer = idx === currentDealerIndex;

            return (
              <div key={idx} className={`absolute z-20 flex items-center gap-2 sm:gap-4 ${posClass}`}>
                <div
                  className={`rounded-[20px] p-1 transition-all duration-300 sm:rounded-[30px] ${
                    isCurrentDealer ? 'scale-105 sm:scale-110' : ''
                  }`}
                >
                  <div
                    className={`mahjong-tile relative flex h-20 w-24 flex-col items-center justify-center overflow-hidden border-2 p-2 sm:h-26 sm:w-32 sm:border-[3px] sm:p-4 ${
                      isCurrentDealer ? 'border-natural-pink shadow-xl' : 'border-transparent'
                    }`}
                  >
                    {isCurrentDealer && (
                      <div className="hidden absolute right-1.5 top-1.5 z-20 rounded-full bg-natural-pink px-2 py-1 text-[10px] font-black leading-none text-white shadow-sm sm:right-2 sm:top-2 sm:px-2.5 sm:text-[11px]">
                        連 {consecutiveWins}
                      </div>
                    )}
                    <div
                      className={`absolute -right-0.5 -top-0.5 flex h-6 w-6 items-center justify-center rounded-bl-lg border-b border-l border-natural-border text-[8px] font-black transition-colors sm:h-8 sm:w-8 sm:rounded-bl-xl sm:text-[10px] ${
                        isCurrentDealer ? 'hidden' : 'bg-natural-bg text-natural-text/50'
                      }`}
                    >
                      {POSITIONS[idx]}
                    </div>

                    <div className="text-center">
                      <p className="w-20 truncate text-xs font-bold leading-tight text-natural-text sm:w-24 sm:text-sm">
                        {player.name}
                      </p>
                    </div>

                    <div className="mt-1 flex items-center sm:mt-2">
                      <span
                        className={`font-mono text-base font-black tracking-tight sm:text-xl ${
                          player.points >= 0 ? 'text-natural-deep-green' : 'text-red-400'
                        }`}
                      >
                        {formatPoints(player.points)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </section>

        <section className="mt-20">
          <div className="mb-8 flex items-center justify-between">
            <h2 className="flex items-center gap-3 text-xs font-black uppercase tracking-widest text-natural-text/40">
              <History className="h-4 w-4" />
              最近戰績
            </h2>
            <div className="rounded-full bg-natural-green px-4 py-1.5 text-[10px] font-bold text-white shadow-lg">
              底 {settings.baseValue} / 台 {settings.pointValue}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {rounds.length === 0 ? (
              <div className="col-span-2 rounded-[40px] border-2 border-dashed border-natural-border bg-white/50 p-12 text-center text-natural-text/40">
                <p className="text-sm italic">尚無對局紀錄</p>
              </div>
            ) : (
              rounds.map((round) => (
                <div
                  key={round.id}
                  className="rounded-[32px] border border-natural-border bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
                >
                  <div className="mb-4 flex items-start justify-between">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-white shadow-sm ${
                          round.type === 'self-draw'
                            ? 'bg-natural-green'
                            : round.type === 'discard'
                              ? 'bg-natural-pink'
                              : 'bg-natural-text/30'
                        }`}
                      >
                        {round.type === 'self-draw' ? '自摸' : round.type === 'discard' ? '放槍' : '流局'}
                      </span>
                      <span className="text-[10px] font-bold text-natural-text/40">
                        {new Date(round.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    {round.type !== 'draw' && (
                      <div className="text-right">
                        <div className="text-xs font-black text-natural-deep-green">
                          {round.basePoints}台 × {round.multiplier}
                        </div>
                        <button
                          onClick={() => setEditingRound(round)}
                          className="mt-2 rounded-full bg-natural-bg px-3 py-1 text-[10px] font-black text-natural-text transition hover:bg-natural-border"
                        >
                          編輯
                        </button>
                      </div>
                    )}
                    {round.type === 'draw' && (
                      <button
                        onClick={() => setEditingRound(round)}
                        className="rounded-full bg-natural-bg px-3 py-1 text-[10px] font-black text-natural-text transition hover:bg-natural-border"
                      >
                        編輯
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {round.settlements.map((settlement, idx) => {
                      const isWinner = round.winnerId === settlement.playerId;
                      const isLoser = round.loserId === settlement.playerId;

                      return (
                        <div
                          key={idx}
                          className={`rounded-2xl p-2 text-center transition-colors ${
                            isWinner
                              ? 'bg-natural-green text-white'
                              : isLoser
                                ? 'bg-natural-pink text-natural-text'
                                : 'bg-natural-bg'
                          }`}
                        >
                          <div
                            className={`mb-0.5 truncate text-[10px] font-bold ${
                              isWinner ? 'text-white/80' : 'text-natural-text/60'
                            }`}
                          >
                            {players[settlement.playerId].name}
                          </div>
                          <div
                            className={`font-mono text-[10px] font-black ${
                              isWinner
                                ? 'text-white'
                                : settlement.delta < 0
                                  ? 'text-natural-text'
                                  : 'text-natural-text/40'
                            }`}
                          >
                            {settlement.delta > 0 ? `+${settlement.delta}` : settlement.delta < 0 ? settlement.delta : '0'}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </main>

      <button
        onClick={() => setIsAddRoundOpen(true)}
        disabled={!roomCode || isSaving}
        className="group fixed bottom-10 right-10 z-40 flex h-20 w-20 items-center justify-center rounded-full border-8 border-white bg-natural-green text-white shadow-2xl transition-transform hover:scale-110 active:scale-90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isSaving ? <LoaderCircle className="h-8 w-8 animate-spin" /> : <Plus className="h-10 w-10 transition-transform group-hover:rotate-90" />}
      </button>

      <AnimatePresence>
        {isRoomOpen && (
          <RoomModal
            roomInput={roomInput}
            setRoomInput={setRoomInput}
            onClose={() => setIsRoomOpen(false)}
            onCreate={() => void joinOrCreateRoom('create')}
            onJoin={() => void joinOrCreateRoom('join')}
            isLoading={isLoadingRoom}
          />
        )}
        {isSettingsOpen && (
          <SettingsModal
            settings={settings}
            players={players}
            onClose={() => setIsSettingsOpen(false)}
            onSave={updateSettings}
            disabled={!roomCode || isSaving}
          />
        )}
        {isAddRoundOpen && (
          <AddRoundModal
            players={players}
            dealerIndex={currentDealerIndex}
            consecutiveWins={consecutiveWins}
            onClose={() => setIsAddRoundOpen(false)}
            onSave={addRound}
            disabled={!roomCode || isSaving}
          />
        )}
        {editingRound && (
          <AddRoundModal
            players={players}
            dealerIndex={editingRound.dealerIndex}
            consecutiveWins={editingRound.consecutiveWins}
            onClose={() => setEditingRound(null)}
            onSave={(winnerId: number | null, loserId: number | null, type: WinningType, pts: number, mult: number) =>
              editRound(editingRound.id, winnerId, loserId, type, pts, mult)
            }
            disabled={!roomCode || isSaving}
            initialRound={editingRound}
            submitLabel="儲存修改"
            title="編輯戰績"
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function RoomModal({
  roomInput,
  setRoomInput,
  onClose,
  onCreate,
  onJoin,
  isLoading,
}: {
  roomInput: string;
  setRoomInput: (value: string) => void;
  onClose: () => void;
  onCreate: () => void;
  onJoin: () => void;
  isLoading: boolean;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        className="w-full max-w-md rounded-[40px] bg-white p-8 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-8 flex items-center justify-between">
          <h2 className="text-2xl font-black text-natural-deep-green">房間同步</h2>
          <button onClick={onClose} className="rounded-full p-2 transition-colors hover:bg-natural-bg">
            <X className="h-6 w-6" />
          </button>
        </div>

        <div className="space-y-4">
          <label className="block">
            <span className="mb-2 block text-sm font-bold text-natural-text/70">房間代碼</span>
            <input
              type="text"
              value={roomInput}
              onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
              placeholder="例如 MAHJONG"
              className="w-full rounded-2xl border-none bg-natural-bg px-4 py-3 font-bold uppercase tracking-widest outline-none focus:ring-2 focus:ring-natural-green"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={onCreate}
              disabled={isLoading}
              className="rounded-2xl bg-natural-green px-4 py-3 font-black text-white shadow-lg transition hover:scale-[1.01] disabled:opacity-50"
            >
              {isLoading ? '建立中...' : '建立房間'}
            </button>
            <button
              onClick={onJoin}
              disabled={isLoading}
              className="rounded-2xl bg-natural-blue px-4 py-3 font-black text-natural-text shadow-lg transition hover:scale-[1.01] disabled:opacity-50"
            >
              {isLoading ? '加入中...' : '加入房間'}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function SettingsModal({ settings, players, onClose, onSave, disabled }: any) {
  const [localSettings, setLocalSettings] = useState(settings);
  const [localPlayers, setLocalPlayers] = useState(players);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-[40px] bg-white p-8 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-8 flex items-center justify-between">
          <h2 className="text-2xl font-black text-natural-deep-green">遊戲設定</h2>
          <button onClick={onClose} className="rounded-full p-2 transition-colors hover:bg-natural-bg">
            <X className="h-6 w-6" />
          </button>
        </div>

        <div className="space-y-6">
          <div className="space-y-4">
            <h3 className="text-xs font-black uppercase tracking-widest text-natural-text/40">金額設定</h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="ml-1 text-sm font-bold">底 ($)</label>
                <input
                  type="number"
                  value={localSettings.baseValue}
                  onChange={(e) =>
                    setLocalSettings({ ...localSettings, baseValue: parseInt(e.target.value) || 0 })
                  }
                  className="w-full rounded-2xl border-none bg-natural-bg px-4 py-3 font-bold outline-none focus:ring-2 focus:ring-natural-green"
                />
              </div>
              <div className="space-y-1">
                <label className="ml-1 text-sm font-bold">台 ($)</label>
                <input
                  type="number"
                  value={localSettings.pointValue}
                  onChange={(e) =>
                    setLocalSettings({ ...localSettings, pointValue: parseInt(e.target.value) || 0 })
                  }
                  className="w-full rounded-2xl border-none bg-natural-bg px-4 py-3 font-bold outline-none focus:ring-2 focus:ring-natural-green"
                />
              </div>
              <div className="col-span-2 space-y-1">
                <label className="ml-1 text-sm font-bold">初始點數</label>
                <input
                  type="number"
                  value={localSettings.initialPoints}
                  onChange={(e) =>
                    setLocalSettings({ ...localSettings, initialPoints: parseInt(e.target.value) || 0 })
                  }
                  className="w-full rounded-2xl border-none bg-natural-bg px-4 py-3 font-bold outline-none focus:ring-2 focus:ring-natural-green"
                />
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <h3 className="text-xs font-black uppercase tracking-widest text-natural-text/40">玩家名稱</h3>
            <div className="space-y-2">
              {localPlayers.map((player: Player, i: number) => (
                <div key={player.id} className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-natural-bg font-black text-natural-text/40">
                    {POSITIONS[i]}
                  </div>
                  <input
                    type="text"
                    value={player.name}
                    onChange={(e) => {
                      const nextPlayers = [...localPlayers];
                      nextPlayers[i].name = e.target.value;
                      setLocalPlayers(nextPlayers);
                    }}
                    className="flex-1 rounded-2xl border-none bg-natural-bg px-4 py-3 font-bold outline-none focus:ring-2 focus:ring-natural-green"
                  />
                </div>
              ))}
            </div>
          </div>

          <button
            onClick={() => onSave(localSettings, localPlayers)}
            disabled={disabled}
            className="mt-4 w-full rounded-3xl bg-natural-green py-4 text-lg font-black text-white shadow-xl transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
          >
            儲存設定
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function AddRoundModal({
  players,
  dealerIndex,
  consecutiveWins,
  onClose,
  onSave,
  disabled,
  initialRound,
  submitLabel = '完成紀錄',
  title = '新增局數',
}: any) {
  const [type, setType] = useState<WinningType>(initialRound?.type ?? 'discard');
  const [winnerId, setWinnerId] = useState<number | null>(initialRound?.winnerId ?? null);
  const [loserId, setLoserId] = useState<number | null>(initialRound?.loserId ?? null);
  const [pts, setPts] = useState(initialRound?.basePoints ?? 1);
  const [mult, setMult] = useState(initialRound?.multiplier ?? 1);

  const handleSubmit = () => {
    if (type !== 'draw' && winnerId === null) {
      alert('請選擇胡牌者');
      return;
    }
    if (type === 'discard' && loserId === null) {
      alert('請選擇放槍者');
      return;
    }
    if (type === 'discard' && winnerId === loserId) {
      alert('胡牌者與放槍者不能是同一人');
      return;
    }
    onSave(winnerId, loserId, type, pts, mult);
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-[40px] bg-white p-8 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-8 flex items-center justify-between">
          <h2 className="text-2xl font-black text-natural-deep-green">{title}</h2>
          <button onClick={onClose} className="rounded-full p-2 transition-colors hover:bg-natural-bg">
            <X className="h-6 w-6" />
          </button>
        </div>

        <div className="space-y-6">
          <div className="flex rounded-2xl bg-natural-bg p-1">
            {(['discard', 'self-draw', 'draw'] as WinningType[]).map((value) => (
              <button
                key={value}
                onClick={() => setType(value)}
                className={`flex-1 rounded-xl py-3 text-sm font-bold transition-all ${
                  type === value ? 'bg-white text-natural-green shadow-sm' : 'text-natural-text/40'
                }`}
              >
                {value === 'discard' ? '放槍' : value === 'self-draw' ? '自摸' : '流局'}
              </button>
            ))}
          </div>

          {type !== 'draw' && (
            <>
              <div className="space-y-3">
                <h3 className="text-xs font-black uppercase tracking-widest text-natural-text/40">誰胡了？</h3>
                <div className="grid grid-cols-2 gap-2">
                  {players.map((player: Player) => (
                    <button
                      key={player.id}
                      onClick={() => setWinnerId(player.id)}
                      className={`rounded-2xl border-2 py-3 text-sm font-bold transition-all ${
                        winnerId === player.id
                          ? 'border-natural-green bg-natural-green text-white shadow-lg'
                          : 'border-natural-border bg-white text-natural-text hover:border-natural-green'
                      }`}
                    >
                      {player.name} {player.id === dealerIndex && '(莊)'}
                    </button>
                  ))}
                </div>
              </div>

              {type === 'discard' && (
                <div className="space-y-3">
                  <h3 className="text-xs font-black uppercase tracking-widest text-natural-text/40">誰放槍？</h3>
                  <div className="grid grid-cols-2 gap-2">
                    {players.map((player: Player) => (
                      <button
                        key={player.id}
                        onClick={() => setLoserId(player.id)}
                        disabled={winnerId === player.id}
                        className={`rounded-2xl border-2 py-3 text-sm font-bold transition-all disabled:opacity-30 ${
                          loserId === player.id
                            ? 'border-natural-pink bg-natural-pink text-white shadow-lg'
                            : 'border-natural-border bg-white text-natural-text hover:border-natural-pink'
                        }`}
                      >
                        {player.name} {player.id === dealerIndex && '(莊)'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-3">
                  <h3 className="text-xs font-black uppercase tracking-widest text-natural-text/40">幾台？</h3>
                  <input
                    type="number"
                    min="0"
                    value={pts}
                    onChange={(e) => setPts(parseInt(e.target.value) || 0)}
                    className="w-full rounded-2xl border-none bg-natural-bg px-4 py-3 font-mono font-bold outline-none focus:ring-2 focus:ring-natural-green"
                  />
                  <div className="flex gap-1">
                    {[1, 3, 5, 8].map((value) => (
                      <button
                        key={value}
                        onClick={() => setPts(value)}
                        className="flex-1 rounded-lg bg-natural-bg py-1 text-[10px] font-bold text-natural-text/60 hover:bg-natural-border"
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-3">
                  <h3 className="text-xs font-black uppercase tracking-widest text-natural-text/40">倍數？</h3>
                  <input
                    type="number"
                    min="1"
                    value={mult}
                    onChange={(e) => setMult(parseInt(e.target.value) || 1)}
                    className="w-full rounded-2xl border-none bg-natural-bg px-4 py-3 font-mono font-bold outline-none focus:ring-2 focus:ring-natural-green"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 rounded-2xl border border-natural-blue/20 bg-natural-blue/10 p-4 text-[10px] leading-relaxed">
                <AlertCircle className="h-4 w-4 shrink-0 text-natural-blue" />
                <p className="font-medium text-natural-text">
                  目前莊家：<span className="font-black">{players[dealerIndex].name}</span> (連 {consecutiveWins})。
                  將額外計算 <span className="font-black text-natural-deep-green">{calculateDealerExtra(consecutiveWins)} 台</span>。
                </p>
              </div>
            </>
          )}

          {type === 'draw' && (
            <div className="space-y-4 p-8 text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-natural-bg text-natural-text/40">
                <RotateCcw className="h-8 w-8" />
              </div>
              <p className="text-sm font-bold text-natural-text">流局：莊家連莊，台數自增。</p>
            </div>
          )}

          <button
            onClick={handleSubmit}
            disabled={disabled}
            className="w-full rounded-3xl bg-natural-green py-4 text-lg font-black text-white shadow-xl transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
          >
            {submitLabel}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
