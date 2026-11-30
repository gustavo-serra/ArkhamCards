import { useContext, useMemo } from 'react';
import { Alert } from 'react-native';
import { useSelector } from 'react-redux';
import { filter, find, flatMap, forEach, isEqual, keys, map, sortBy, sumBy, uniq, values } from 'lodash';
import { t } from 'ttag';

import {
  AssembledDeckState,
  Campaign,
  CampaignId,
  CardPrintingOverrides,
  Deck,
  DeckId,
  DecksMap,
  FIXED_CHAOS_BAG_CAMPAIGN_ID,
  getDeckId,
  PhysicalCollectionMode,
  PhysicalDeckAssemblyEntry,
  Slots,
} from '@actions/types';
import {
  AppState,
  getAllDecks,
  getAssembledDecks,
  getCardPrintingOverrides,
  getDeck,
  getDeckToCampaignMap,
  getPackQuantities,
  getPacksInCollection,
  getPhysicalCollectionMode,
} from '@reducers';
import { usePlayerCards, useSettingValue } from '@components/core/hooks';
import { PlayerCardContext } from '@data/sqlite/PlayerCardContext';
import Card, { CardsMap } from '@data/types/Card';
import { calculateCardCollectionQuantity, getCanonicalCardCode } from '@data/types/cardHelpers';
import { RANDOM_BASIC_WEAKNESS } from '@app_constants';
import ArkhamCardsAuthContext from '@lib/ArkhamCardsAuthContext';
import { useGetMyCampaignsQuery, useGetMyDecksQuery } from '@generated/graphql/apollo-schema';
import { LatestDeckRemote } from '@data/remote/types';

export interface TrackedPhysicalDeck {
  deckKey: string;
  deckId: DeckId;
  deck: Deck;
  investigatorCode: string;
  campaignId?: CampaignId;
  campaignUuid?: string;
  campaignName?: string;
  isArchivedCampaign: boolean;
  tracked: boolean;
  assembled: boolean;
  assembledAt: string;
  campaignRecencyMs?: number;
  physicalSlots: Slots;
  confirmedSlots?: { [canonicalCode: string]: number | undefined };
  targetSlots: Slots;
  hasPendingUpgrade: boolean;
}

export interface CardPhysicalHolder {
  deckKey: string;
  deckId: DeckId;
  deckName: string;
  investigatorCode: string;
  campaignId?: CampaignId;
  campaignName?: string;
  assembledAt: string;
  campaignRecencyMs?: number;
  physicalCopies: number;
  targetCopies: number;
  heldCopies: number;
  uncertainCopies: number;
  uncertainWithDecks: string[];
  borrowedCopies: number;
  borrowedByDecks: string[];
  hasPendingUpgrade: boolean;
}

export interface CardPhysicalAllocation {
  canonicalCode: string;
  totalOwned: number;
  inBinder: number;
  totalAllocated: number;
  totalPhysicalRequested: number;
  conflictCount: number;
  holders: CardPhysicalHolder[];
}

export interface ChecklistCardQuantity {
  code: string;
  canonicalCode: string;
  count: number;
}

export interface ChecklistRetrieveItem extends ChecklistCardQuantity {
  fromDeckKey: string;
  fromDeckId: DeckId;
  fromDeckName: string;
  fromInvestigatorCode: string;
  fromCampaignName?: string;
}

export interface DeckPhysicalChecklistPlan {
  deckKey: string;
  tracked: boolean;
  assembled: boolean;
  assembledAt?: string;
  hasPendingUpgrade: boolean;
  totalTargetCount: number;
  inDeckboxCount: number;
  uncertainCount: number;
  borrowedFromSelfCount: number;
  toReturnToBinder: ChecklistCardQuantity[];
  toRetrieveFromOtherDecks: ChecklistRetrieveItem[];
  toTakeFromBinder: ChecklistCardQuantity[];
  alreadyInDeckbox: ChecklistCardQuantity[];
  missingFromCollection: ChecklistCardQuantity[];
}

export function getSafeDeckUuid(deckId: DeckId | undefined): string {
  if (!deckId) {
    return '';
  }
  if (deckId.uuid && deckId.uuid !== 'undefined') {
    return deckId.uuid;
  }
  if (deckId.id !== undefined) {
    return `${deckId.id}`;
  }
  if (deckId.serverId !== undefined) {
    return `server_${deckId.serverId}`;
  }
  return '';
}

function findMatchingAssembledState(
  deckId: DeckId | undefined,
  assembledDecks?: { [deckKey: string]: AssembledDeckState | undefined }
): AssembledDeckState | undefined {
  if (!deckId || !assembledDecks) {
    return undefined;
  }
  const safeUuid = getSafeDeckUuid(deckId);
  if (safeUuid && assembledDecks[safeUuid]) {
    return assembledDecks[safeUuid];
  }
  return find(values(assembledDecks), entry => {
    if (!entry) {
      return false;
    }
    const entryUuid = getSafeDeckUuid(entry.deckId);
    if (safeUuid && (entry.deckKey === safeUuid || entryUuid === safeUuid)) {
      return true;
    }
    if (deckId.serverId !== undefined && entry.deckId?.serverId === deckId.serverId) {
      return true;
    }
    if (deckId.id !== undefined && entry.deckId?.id === deckId.id) {
      return true;
    }
    return false;
  });
}

/**
 * Walks backwards through `previousDeckId` to find a stable root deck UUID across XP upgrades,
 * or returns any ancestor UUID that has an explicit entry in `assembledDecks`.
 */
export function resolveCanonicalDeckKey(
  deck: Deck,
  allDecks: DecksMap,
  assembledDecks?: { [deckKey: string]: AssembledDeckState | undefined }
): string {
  const deckId = getDeckId(deck);
  const currentUuid = getSafeDeckUuid(deckId);
  if (!currentUuid) {
    return '';
  }
  if (assembledDecks && assembledDecks[currentUuid]) {
    return currentUuid;
  }
  const directMatch = findMatchingAssembledState(deckId, assembledDecks);
  if (directMatch?.deckKey) {
    return directMatch.deckKey;
  }
  const visited = new Set<string>([currentUuid]);
  let curr: Deck | undefined = deck;
  let rootUuid = currentUuid;
  while (curr && curr.previousDeckId) {
    const prevUuid = getSafeDeckUuid(curr.previousDeckId);
    if (!prevUuid || visited.has(prevUuid)) {
      break;
    }
    visited.add(prevUuid);
    if (assembledDecks && assembledDecks[prevUuid]) {
      return prevUuid;
    }
    const prevMatch = findMatchingAssembledState(curr.previousDeckId, assembledDecks);
    if (prevMatch?.deckKey) {
      return prevMatch.deckKey;
    }
    const prevDeck = getDeck(allDecks, curr.previousDeckId);
    if (!prevDeck) {
      rootUuid = prevUuid;
      break;
    }
    const nextRoot = getSafeDeckUuid(getDeckId(prevDeck));
    if (nextRoot) {
      rootUuid = nextRoot;
    }
    curr = prevDeck;
  }
  return rootUuid;
}

export function resolveDeckByKeyOrId(
  deckId: DeckId | undefined,
  allDecks: DecksMap,
  assembledDecks: { [deckKey: string]: AssembledDeckState | undefined }
): { deck?: Deck; deckKey: string; state?: AssembledDeckState } {
  const safeUuid = getSafeDeckUuid(deckId);
  if (!deckId || !safeUuid) {
    return { deckKey: '' };
  }
  const matchedState = findMatchingAssembledState(deckId, assembledDecks);
  const deck = getDeck(allDecks, deckId);
  if (!deck) {
    const key = matchedState?.deckKey || safeUuid;
    return {
      deckKey: key,
      state: assembledDecks[key] || matchedState,
    };
  }
  // Walk forward to latest version if needed
  let latest: Deck = deck;
  const visited = new Set<string>([getSafeDeckUuid(getDeckId(latest))]);
  while (latest.nextDeckId) {
    const nextUuid = getSafeDeckUuid(latest.nextDeckId);
    if (!nextUuid || visited.has(nextUuid)) {
      break;
    }
    visited.add(nextUuid);
    const nextDeck = getDeck(allDecks, latest.nextDeckId);
    if (!nextDeck) {
      break;
    }
    latest = nextDeck;
  }
  const deckKey = resolveCanonicalDeckKey(latest, allDecks, assembledDecks) || safeUuid;
  return {
    deck: latest,
    deckKey,
    state: assembledDecks[deckKey] || assembledDecks[safeUuid] || matchedState,
  };
}

function normalizeSlots(slots: Slots | undefined): Slots {
  const result: Slots = {};
  if (!slots) {
    return result;
  }
  forEach(slots, (count, code) => {
    if (count > 0 && code !== RANDOM_BASIC_WEAKNESS) {
      result[code] = count;
    }
  });
  return result;
}

function areSlotsEqual(a: Slots | undefined, b: Slots | undefined): boolean {
  return isEqual(normalizeSlots(a), normalizeSlots(b));
}

interface CampaignStatusLike {
  uuid: string;
  serverId?: number;
  name?: string;
  archived?: boolean;
  updatedAtIso?: string;
}

function parseTimestampMs(value?: Date | string | number | null): number {
  if (!value) {
    return 0;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return isNaN(ms) ? 0 : ms;
  }
  if (typeof value === 'number') {
    return isNaN(value) ? 0 : value;
  }
  const ms = Date.parse(value);
  return isNaN(ms) ? 0 : ms;
}

function getCampaignPlayRecencyMs(
  campaign?: Campaign,
  campaignStatus?: CampaignStatusLike,
  guide?: { lastUpdated?: Date | string | number },
  decksInCampaign?: Deck[]
): number {
  let maxMs = 0;
  if (campaign) {
    maxMs = Math.max(maxMs, parseTimestampMs(campaign.lastUpdated));
    forEach(campaign.scenarioResults || [], sr => {
      maxMs = Math.max(
        maxMs,
        parseTimestampMs(sr.completedAt),
        parseTimestampMs(sr.startedAt)
      );
    });
  }
  if (guide) {
    maxMs = Math.max(maxMs, parseTimestampMs(guide.lastUpdated));
  }
  if (campaignStatus?.updatedAtIso) {
    maxMs = Math.max(maxMs, parseTimestampMs(campaignStatus.updatedAtIso));
  }
  forEach(decksInCampaign || [], d => {
    maxMs = Math.max(
      maxMs,
      parseTimestampMs(d.date_update),
      parseTimestampMs(d.date_creation)
    );
  });
  return maxMs;
}

function getFallbackTimestamp(
  deck: Deck,
  campaign?: Campaign,
  campaignStatus?: CampaignStatusLike,
  guide?: { lastUpdated?: Date | string | number },
  campaignRecencyMs?: number
): string {
  const recencyMs = campaignRecencyMs !== undefined
    ? campaignRecencyMs
    : getCampaignPlayRecencyMs(campaign, campaignStatus, guide, [deck]);
  if (recencyMs > 0) {
    return new Date(recencyMs).toISOString();
  }
  return deck.date_update || deck.date_creation || new Date(0).toISOString();
}

export function buildChronologicalOpenCampaignAssemblyEntries(
  allTrackedDecks: TrackedPhysicalDeck[],
  assembledDecksState: { [deckKey: string]: AssembledDeckState | undefined },
  includeAlreadyAssembled: boolean = false
): PhysicalDeckAssemblyEntry[] {
  const candidates = filter(allTrackedDecks, d => {
    if (!d.campaignId || d.isArchivedCampaign) {
      return false;
    }
    if (!includeAlreadyAssembled && d.assembled) {
      return false;
    }
    const safeUuid = getSafeDeckUuid(d.deckId);
    const state =
      assembledDecksState[d.deckKey] ||
      (safeUuid ? assembledDecksState[safeUuid] : undefined);
    if (state && state.tracked === false) {
      return false;
    }
    if (!includeAlreadyAssembled && state?.assembled) {
      return false;
    }
    return true;
  });

  // Group by campaign so decks in the same campaign share campaign play recency
  // and never interleave with other campaigns.
  const campaignBuckets: {
    [campaignKey: string]: {
      recencyMs: number;
      decks: TrackedPhysicalDeck[];
    };
  } = {};

  forEach(candidates, d => {
    const cKey = d.campaignUuid || d.campaignId?.campaignId || d.deckKey;
    const deckMs = (d.campaignRecencyMs && d.campaignRecencyMs > 0)
      ? d.campaignRecencyMs
      : Math.max(
          0,
          parseTimestampMs(d.deck.date_update),
          parseTimestampMs(d.deck.date_creation),
          parseTimestampMs(d.assembledAt)
        );
    if (!campaignBuckets[cKey]) {
      campaignBuckets[cKey] = { recencyMs: deckMs, decks: [] };
    } else if (deckMs > campaignBuckets[cKey].recencyMs) {
      campaignBuckets[cKey].recencyMs = deckMs;
    }
    campaignBuckets[cKey].decks.push(d);
  });

  // Sort oldest played campaign first -> newest played campaign last
  const sortedCampaigns = sortBy(values(campaignBuckets), b => b.recencyMs);
  const nowBase = Date.now() - sortedCampaigns.length * 10000;
  const entries: PhysicalDeckAssemblyEntry[] = [];

  forEach(sortedCampaigns, (bucket, campaignIdx) => {
    const campaignBaseMs = bucket.recencyMs > 0 ? bucket.recencyMs : nowBase + campaignIdx * 10000;
    forEach(bucket.decks, (d, deckIdx) => {
      entries.push({
        deckKey: d.deckKey,
        campaignId: d.campaignId,
        campaignName: d.campaignName,
        investigatorCode: d.investigatorCode,
        deckId: d.deckId,
        deckName: d.deck.name,
        physicalSlots: d.targetSlots,
        assembledAt: new Date(campaignBaseMs + campaignIdx * 1000 + deckIdx).toISOString(),
      });
    });
  });

  return entries;
}

export function promptChronologicalOpenCampaignAssembly(
  entries: PhysicalDeckAssemblyEntry[],
  onConfirm: () => void,
  enablePhysicalModeFirst?: boolean
): void {
  const deckCount = entries.length;
  const campaignCount = uniq(
    map(entries, e => e.campaignId?.campaignId).filter((id): id is string => !!id)
  ).length;
  const message = enablePhysicalModeFirst
    ? t`You have ${deckCount} deck(s) across ${campaignCount} open campaign(s). Enable physical collection tracking and assemble them in chronological order (oldest played first)? Remaining uncontested cards stay marked in older campaigns, while newer campaigns hold physical priority on shared cards and older decks show missing cards.`
    : t`You have ${deckCount} deck(s) across ${campaignCount} open campaign(s) not yet assembled. Assemble them now in chronological order (oldest played first)? Remaining uncontested cards stay marked in older campaigns, while newer campaigns hold physical priority on shared cards and older decks show missing cards.`;
  Alert.alert(
    t`Assemble Open Campaigns Chronologically?`,
    message,
    [
      {
        text: t`Not Now`,
        style: 'cancel',
      },
      {
        text: t`Assemble Chronologically`,
        onPress: onConfirm,
      },
    ]
  );
}

export function isDeckTrackedAndAssembled(
  mode: PhysicalCollectionMode,
  state: AssembledDeckState | undefined,
  campaign: { archived?: boolean } | undefined
): { tracked: boolean; assembled: boolean } {
  if (mode === 'disabled') {
    return { tracked: false, assembled: false };
  }
  if (state && state.tracked === false) {
    return { tracked: false, assembled: false };
  }
  if (state && state.assembled) {
    return { tracked: true, assembled: true };
  }
  if (mode === 'manual') {
    return {
      tracked: !!state?.tracked,
      assembled: !!state?.assembled,
    };
  }
  if (mode === 'active_campaigns') {
    const isActiveCampaignDeck = !!campaign && !campaign.archived;
    if (state?.assembled === false) {
      return { tracked: isActiveCampaignDeck || !!state?.tracked, assembled: false };
    }
    return {
      tracked: isActiveCampaignDeck || !!state?.tracked,
      assembled: isActiveCampaignDeck,
    };
  }
  // mode === 'all_decks'
  const isArchived = !!campaign?.archived;
  if (state?.assembled === false) {
    return { tracked: !isArchived || !!state?.tracked, assembled: false };
  }
  return {
    tracked: !isArchived || !!state?.tracked,
    assembled: !isArchived,
  };
}

/**
 * Returns all latest decks in the app (Redux local/ArkhamDB decks, Remote Arkham Cards Cloud decks,
 * and any explicitly assembled decks) with their physical assembly status and slots.
 */
export function useTrackedPhysicalDecks(
  enabled: boolean = true,
  ignoreDisabledMode: boolean = false
): {
  mode: PhysicalCollectionMode;
  allTrackedDecks: TrackedPhysicalDeck[];
  assembledDecksList: TrackedPhysicalDeck[];
} {
  const mode = useSelector(getPhysicalCollectionMode);
  const assembledDecks = useSelector(getAssembledDecks);
  const allDecks = useSelector(getAllDecks);
  const deckToCampaign = useSelector(getDeckToCampaignMap);
  const allCampaigns = useSelector((state: AppState) => state.campaigns_2.all);
  const allGuides = useSelector((state: AppState) => state.guides.all);

  const effectiveEnabled = enabled && (ignoreDisabledMode || mode !== 'disabled');
  const { userId } = useContext(ArkhamCardsAuthContext);
  const skipRemote = !userId || !effectiveEnabled;
  const { data: remoteDecksData } = useGetMyDecksQuery({
    variables: { userId: userId || '' },
    skip: skipRemote,
    fetchPolicy: 'cache-only',
  });
  const { data: remoteCampaignsData } = useGetMyCampaignsQuery({
    variables: { userId: userId || '' },
    skip: skipRemote,
    fetchPolicy: 'cache-only',
  });

  return useMemo(() => {
    if (!effectiveEnabled) {
      return {
        mode,
        allTrackedDecks: [],
        assembledDecksList: [],
      };
    }
    const remoteCampaignMap: { [uuid: string]: CampaignStatusLike | undefined } = {};

    forEach(remoteCampaignsData?.users_by_pk?.campaigns || [], entry => {
      const c = entry.campaign;
      if (c && c.uuid) {
        const parentArchived = !!c.archived;
        const parentUpdatedIso = c.updated_at ? new Date(Date.parse(c.updated_at)).toISOString() : undefined;
        remoteCampaignMap[c.uuid] = {
          uuid: c.uuid,
          serverId: c.id,
          name: c.name || undefined,
          archived: parentArchived,
          updatedAtIso: parentUpdatedIso,
        };
        if (c.link_a_campaign?.uuid) {
          const a = c.link_a_campaign;
          remoteCampaignMap[a.uuid] = {
            uuid: a.uuid,
            serverId: a.id,
            name: a.name || c.name || undefined,
            archived: parentArchived || !!a.archived,
            updatedAtIso: a.updated_at ? new Date(Date.parse(a.updated_at)).toISOString() : parentUpdatedIso,
          };
        }
        if (c.link_b_campaign?.uuid) {
          const b = c.link_b_campaign;
          remoteCampaignMap[b.uuid] = {
            uuid: b.uuid,
            serverId: b.id,
            name: b.name || c.name || undefined,
            archived: parentArchived || !!b.archived,
            updatedAtIso: b.updated_at ? new Date(Date.parse(b.updated_at)).toISOString() : parentUpdatedIso,
          };
        }
      }
    });

    const latestDecks = filter(values(allDecks), (d): d is Deck => !!d && !d.nextDeckId);
    const decksByCampaignUuid: { [uuid: string]: Deck[] } = {};
    forEach(latestDecks, d => {
      const safeUuid = getSafeDeckUuid(getDeckId(d));
      const camp = safeUuid ? deckToCampaign[safeUuid] : undefined;
      if (camp?.uuid) {
        if (!decksByCampaignUuid[camp.uuid]) {
          decksByCampaignUuid[camp.uuid] = [];
        }
        decksByCampaignUuid[camp.uuid].push(d);
      }
    });
    const campaignRecencyMap: { [uuid: string]: number } = {};
    forEach(allCampaigns, camp => {
      if (camp?.uuid) {
        campaignRecencyMap[camp.uuid] = getCampaignPlayRecencyMs(
          camp,
          remoteCampaignMap[camp.uuid],
          allGuides[camp.uuid],
          decksByCampaignUuid[camp.uuid]
        );
      }
    });
    forEach(remoteCampaignMap, rc => {
      if (rc?.uuid) {
        const recency = getCampaignPlayRecencyMs(undefined, rc, allGuides[rc.uuid], decksByCampaignUuid[rc.uuid]);
        if (recency > (campaignRecencyMap[rc.uuid] || 0)) {
          campaignRecencyMap[rc.uuid] = recency;
        }
      }
    });

    const allTrackedDecks: TrackedPhysicalDeck[] = [];
    const seenDeckKeys = new Set<string>();
    const seenDeckUuids = new Set<string>();

    // 1. Process all Redux decks (local + ArkhamDB synced decks)
    forEach(latestDecks, deck => {
      const deckId = getDeckId(deck);
      const safeUuid = getSafeDeckUuid(deckId);
      if (!safeUuid) {
        return;
      }
      const campaign = deckToCampaign[safeUuid];
      if (campaign && campaign.uuid === FIXED_CHAOS_BAG_CAMPAIGN_ID.campaignId) {
        return;
      }
      const deckKey = resolveCanonicalDeckKey(deck, allDecks, assembledDecks) || safeUuid;
      const state = assembledDecks[deckKey] || assembledDecks[safeUuid] || findMatchingAssembledState(deckId, assembledDecks);
      const resolvedLocalCampaign = campaign || (state?.campaignId ? allCampaigns[state.campaignId.campaignId] : undefined);
      const resolvedRemoteCampaign = state?.campaignId ? remoteCampaignMap[state.campaignId.campaignId] : undefined;
      const campaignStatus: CampaignStatusLike | undefined = resolvedLocalCampaign
        ? {
            uuid: resolvedLocalCampaign.uuid,
            serverId: resolvedLocalCampaign.serverId,
            name: resolvedLocalCampaign.name,
            archived: !!resolvedLocalCampaign.archived,
          }
        : resolvedRemoteCampaign || (state?.campaignId ? {
            uuid: state.campaignId.campaignId,
            serverId: state.campaignId.serverId,
            name: state.campaignName,
            archived: false,
          } : undefined);

      const { tracked, assembled } = isDeckTrackedAndAssembled(mode, state, campaignStatus);
      const targetSlots = normalizeSlots(deck.slots);
      const physicalSlots = (assembled && state?.physicalSlots && keys(state.physicalSlots).length > 0)
        ? normalizeSlots(state.physicalSlots)
        : targetSlots;
      const hasPendingUpgrade = assembled && !areSlotsEqual(physicalSlots, targetSlots);
      const resolvedGuide = resolvedLocalCampaign ? allGuides[resolvedLocalCampaign.uuid] : undefined;
      const cUuid = campaignStatus?.uuid || state?.campaignId?.campaignId;
      const recencyMs = cUuid ? campaignRecencyMap[cUuid] : undefined;
      const assembledAt = state?.assembledAt || getFallbackTimestamp(deck, resolvedLocalCampaign, campaignStatus, resolvedGuide, recencyMs);

      seenDeckKeys.add(deckKey);
      seenDeckUuids.add(safeUuid);

      allTrackedDecks.push({
        deckKey,
        deckId: state?.deckId || deckId,
        deck,
        investigatorCode: deck.investigator_code,
        campaignId: campaignStatus ? { campaignId: campaignStatus.uuid, serverId: campaignStatus.serverId } : state?.campaignId,
        campaignUuid: campaignStatus?.uuid || state?.campaignId?.campaignId,
        campaignName: campaignStatus?.name || state?.campaignName,
        isArchivedCampaign: !!campaignStatus?.archived,
        tracked,
        assembled,
        assembledAt,
        physicalSlots,
        confirmedSlots: state?.confirmedSlots,
        targetSlots,
        hasPendingUpgrade,
      });
    });

    // 2. Process Remote Arkham Cards Cloud decks from Apollo cache
    forEach(remoteDecksData?.users_by_pk?.decks || [], entry => {
      if (!entry.deck) {
        return;
      }
      const remoteDeck = new LatestDeckRemote(entry.deck);
      const deckId = remoteDeck.id;
      const safeUuid = getSafeDeckUuid(deckId);
      if (!safeUuid) {
        return;
      }
      const deckKey = resolveCanonicalDeckKey(remoteDeck.deck, allDecks, assembledDecks) || safeUuid;
      if (seenDeckKeys.has(deckKey) || seenDeckUuids.has(safeUuid)) {
        return;
      }
      const state = assembledDecks[deckKey] || assembledDecks[safeUuid] || findMatchingAssembledState(deckId, assembledDecks);
      const campaignUuid = remoteDeck.campaign?.id.campaignId || state?.campaignId?.campaignId;
      if (campaignUuid === FIXED_CHAOS_BAG_CAMPAIGN_ID.campaignId) {
        return;
      }
      const localCampaign = campaignUuid ? allCampaigns[campaignUuid] : undefined;
      const remoteCampaign = campaignUuid ? remoteCampaignMap[campaignUuid] : undefined;
      const campaignStatus: CampaignStatusLike | undefined = localCampaign
        ? {
            uuid: localCampaign.uuid,
            serverId: localCampaign.serverId,
            name: localCampaign.name,
            archived: !!localCampaign.archived,
          }
        : remoteCampaign || (remoteDeck.campaign ? {
            uuid: remoteDeck.campaign.id.campaignId,
            serverId: remoteDeck.campaign.id.serverId,
            name: remoteDeck.campaign.name,
            archived: false,
          } : (state?.campaignId ? {
            uuid: state.campaignId.campaignId,
            serverId: state.campaignId.serverId,
            name: state.campaignName,
            archived: false,
          } : undefined));

      const { tracked, assembled } = isDeckTrackedAndAssembled(mode, state, campaignStatus);
      const targetSlots = normalizeSlots(remoteDeck.deck.slots);
      const physicalSlots = (assembled && state?.physicalSlots && keys(state.physicalSlots).length > 0)
        ? normalizeSlots(state.physicalSlots)
        : targetSlots;
      const hasPendingUpgrade = assembled && !areSlotsEqual(physicalSlots, targetSlots);
      const resolvedGuide = localCampaign ? allGuides[localCampaign.uuid] : undefined;
      const assembledAt = state?.assembledAt || getFallbackTimestamp(remoteDeck.deck, localCampaign, campaignStatus, resolvedGuide);

      seenDeckKeys.add(deckKey);
      seenDeckUuids.add(safeUuid);

      allTrackedDecks.push({
        deckKey,
        deckId,
        deck: remoteDeck.deck,
        investigatorCode: remoteDeck.investigator || remoteDeck.deck.investigator_code,
        campaignId: campaignStatus ? { campaignId: campaignStatus.uuid, serverId: campaignStatus.serverId } : (remoteDeck.campaign?.id || state?.campaignId),
        campaignUuid: campaignStatus?.uuid || campaignUuid,
        campaignName: campaignStatus?.name || remoteDeck.campaign?.name || state?.campaignName,
        isArchivedCampaign: !!campaignStatus?.archived,
        tracked,
        assembled,
        assembledAt,
        physicalSlots,
        confirmedSlots: state?.confirmedSlots,
        targetSlots,
        hasPendingUpgrade,
      });
    });

    // 3. Synthesize any remaining entries in `assembledDecks` that weren't in `allDecks` or `remoteDecksData`
    forEach(assembledDecks, (state, key) => {
      if (!state || !state.deckId) {
        return;
      }
      const safeUuid = getSafeDeckUuid(state.deckId);
      const deckKey = state.deckKey || key || safeUuid;
      if (!deckKey || seenDeckKeys.has(deckKey) || (safeUuid && seenDeckUuids.has(safeUuid))) {
        return;
      }
      const campaignUuid = state.campaignId?.campaignId;
      if (campaignUuid === FIXED_CHAOS_BAG_CAMPAIGN_ID.campaignId) {
        return;
      }
      const localCampaign = campaignUuid ? allCampaigns[campaignUuid] : undefined;
      const remoteCampaign = campaignUuid ? remoteCampaignMap[campaignUuid] : undefined;
      const campaignStatus: CampaignStatusLike | undefined = localCampaign
        ? {
            uuid: localCampaign.uuid,
            serverId: localCampaign.serverId,
            name: localCampaign.name,
            archived: !!localCampaign.archived,
          }
        : remoteCampaign || (state.campaignId ? {
            uuid: state.campaignId.campaignId,
            serverId: state.campaignId.serverId,
            name: state.campaignName,
            archived: false,
          } : undefined);

      const { tracked, assembled } = isDeckTrackedAndAssembled(mode, state, campaignStatus);
      const normalizedPhysical = normalizeSlots(state.physicalSlots);
      const synthesizedDeck: Deck = state.deckId.local ? {
        local: true,
        uuid: safeUuid || deckKey,
        name: state.deckName || state.investigatorCode,
        investigator_code: state.investigatorCode,
        slots: normalizedPhysical,
        ignoreDeckLimitSlots: {},
        date_creation: state.assembledAt,
        date_update: state.assembledAt,
      } : {
        local: undefined,
        uuid: undefined,
        id: state.deckId.id || 0,
        user_id: state.deckId.arkhamdb_user || 0,
        name: state.deckName || state.investigatorCode,
        investigator_code: state.investigatorCode,
        slots: normalizedPhysical,
        ignoreDeckLimitSlots: {},
        date_creation: state.assembledAt,
        date_update: state.assembledAt,
      };

      seenDeckKeys.add(deckKey);
      if (safeUuid) {
        seenDeckUuids.add(safeUuid);
      }

      allTrackedDecks.push({
        deckKey,
        deckId: state.deckId,
        deck: synthesizedDeck,
        investigatorCode: state.investigatorCode,
        campaignId: state.campaignId,
        campaignUuid,
        campaignName: state.campaignName || campaignStatus?.name,
        isArchivedCampaign: !!campaignStatus?.archived,
        tracked,
        assembled,
        assembledAt: state.assembledAt,
        physicalSlots: normalizedPhysical,
        confirmedSlots: state.confirmedSlots,
        targetSlots: normalizedPhysical,
        hasPendingUpgrade: false,
      });
    });

    forEach(allTrackedDecks, d => {
      if (d.campaignUuid) {
        const localCamp = allCampaigns[d.campaignUuid];
        const remoteCamp = remoteCampaignMap[d.campaignUuid];
        const guide = allGuides[d.campaignUuid];
        const recency = getCampaignPlayRecencyMs(localCamp, remoteCamp, guide, [d.deck]);
        if (recency > (campaignRecencyMap[d.campaignUuid] || 0)) {
          campaignRecencyMap[d.campaignUuid] = recency;
        }
      }
    });
    forEach(allTrackedDecks, d => {
      if (d.campaignUuid && campaignRecencyMap[d.campaignUuid]) {
        d.campaignRecencyMs = campaignRecencyMap[d.campaignUuid];
      }
    });

    // Sort newest campaign / newest explicit assembly/reclaim first (higher priority for physical possession)
    const sorted = sortBy(
      allTrackedDecks,
      d => -Math.max(d.campaignRecencyMs || 0, parseTimestampMs(d.assembledAt)),
      d => -parseTimestampMs(d.assembledAt)
    );
    const assembledDecksList = filter(sorted, d => d.assembled);

    return {
      mode,
      allTrackedDecks: sorted,
      assembledDecksList,
    };
  }, [effectiveEnabled, enabled, ignoreDisabledMode, mode, assembledDecks, allDecks, deckToCampaign, allCampaigns, allGuides, remoteDecksData, remoteCampaignsData]);
}

function getCardOwnedCount(
  card: Card | undefined,
  inCollection: { [pack_code: string]: boolean },
  ignoreCollection: boolean,
  packQuantities: { [pack_code: string]: number | undefined },
  printingOverrides: CardPrintingOverrides
): number {
  if (!card) {
    return 0;
  }
  return calculateCardCollectionQuantity(
    card,
    inCollection,
    ignoreCollection,
    packQuantities,
    printingOverrides
  );
}

/**
 * Computes global physical card allocation across all assembled decks,
 * grouping printings/duplicates by `canonicalCode` and assigning physical copies
 * in descending order of `assembledAt` (most recently assembled deck holds physical priority).
 */
export function usePhysicalCollectionAllocations(
  extraCards?: CardsMap,
  enabled: boolean = true
): {
  mode: PhysicalCollectionMode;
  assembledDecksList: TrackedPhysicalDeck[];
  allTrackedDecks: TrackedPhysicalDeck[];
  allocationsByCanonicalCode: { [canonicalCode: string]: CardPhysicalAllocation };
  cardsMap: CardsMap;
  loading: boolean;
} {
  const { mode, allTrackedDecks, assembledDecksList } = useTrackedPhysicalDecks(enabled);
  const inCollection = useSelector(getPacksInCollection);
  const packQuantities = useSelector(getPackQuantities);
  const printingOverrides = useSelector(getCardPrintingOverrides);
  const ignoreCollection = useSettingValue('ignore_collection');
  const { getExistingCards } = useContext(PlayerCardContext);

  const neededCodes = useMemo(() => {
    if (!enabled || mode === 'disabled' || assembledDecksList.length === 0) {
      return [];
    }
    const rawCodes = uniq(
      flatMap(assembledDecksList, d => [
        d.investigatorCode,
        ...keys(d.physicalSlots),
        ...keys(d.targetSlots),
      ])
    );
    if (!extraCards) {
      return rawCodes;
    }
    return filter(rawCodes, code => !extraCards[code]);
  }, [enabled, mode, assembledDecksList, extraCards]);

  const [fetchedCards, loading] = usePlayerCards(neededCodes, false, 0);

  const cardsMap = useMemo(() => {
    const existing = getExistingCards ? getExistingCards(0) : {};
    return {
      ...existing,
      ...(fetchedCards || {}),
      ...(extraCards || {}),
    };
  }, [getExistingCards, fetchedCards, extraCards]);

  const allocationsByCanonicalCode = useMemo(() => {
    const result: { [canonicalCode: string]: CardPhysicalAllocation } = {};
    if (mode === 'disabled') {
      return result;
    }

    // Collect all canonical codes referenced by assembled decks
    const canonicalToSampleCard: { [canonicalCode: string]: Card | undefined } = {};
    const canonicalToDeckRequests: {
      [canonicalCode: string]: {
        deck: TrackedPhysicalDeck;
        physicalCopies: number;
        targetCopies: number;
      }[];
    } = {};

    forEach(assembledDecksList, trackedDeck => {
      const canonicalPhysicalCounts: { [canonicalCode: string]: number } = {};
      const canonicalTargetCounts: { [canonicalCode: string]: number } = {};

      forEach(trackedDeck.physicalSlots, (qty, code) => {
        const card = cardsMap[code];
        const canonicalCode = card ? getCanonicalCardCode(card) : code;
        if (card && !canonicalToSampleCard[canonicalCode]) {
          canonicalToSampleCard[canonicalCode] = card;
        }
        canonicalPhysicalCounts[canonicalCode] = (canonicalPhysicalCounts[canonicalCode] || 0) + qty;
      });

      forEach(trackedDeck.targetSlots, (qty, code) => {
        const card = cardsMap[code];
        const canonicalCode = card ? getCanonicalCardCode(card) : code;
        if (card && !canonicalToSampleCard[canonicalCode]) {
          canonicalToSampleCard[canonicalCode] = card;
        }
        canonicalTargetCounts[canonicalCode] = (canonicalTargetCounts[canonicalCode] || 0) + qty;
      });

      const allCanonicalsForDeck = uniq([
        ...keys(canonicalPhysicalCounts),
        ...keys(canonicalTargetCounts),
      ]);

      forEach(allCanonicalsForDeck, canonicalCode => {
        const physicalCopies = canonicalPhysicalCounts[canonicalCode] || 0;
        const targetCopies = canonicalTargetCounts[canonicalCode] || 0;
        if (physicalCopies > 0 || targetCopies > 0) {
          if (!canonicalToDeckRequests[canonicalCode]) {
            canonicalToDeckRequests[canonicalCode] = [];
          }
          canonicalToDeckRequests[canonicalCode].push({
            deck: trackedDeck,
            physicalCopies,
            targetCopies,
          });
        }
      });
    });

    // Since `assembledDecksList` is already sorted by effective recency / `assembledAt` descending,
    // for each card the highest-priority campaign holds physical priority with certainty, while
    // contested remaining copies among multiple older campaigns automatically enter as "uncertain (?)"
    // unless manually confirmed.
    forEach(canonicalToDeckRequests, (requests, canonicalCode) => {
      const sampleCard = canonicalToSampleCard[canonicalCode] || cardsMap[canonicalCode];
      const totalOwned = getCardOwnedCount(
        sampleCard,
        inCollection,
        ignoreCollection,
        packQuantities,
        printingOverrides
      );

      let remainingAvailable = totalOwned;
      let totalAllocated = 0;
      let totalPhysicalRequested = 0;
      const activeClaimers: string[] = [];

      const getDeckLabel = (d: TrackedPhysicalDeck): string =>
        d.campaignName ? `${d.deck.name} (${d.campaignName})` : d.deck.name;

      const topRequest = requests[0];
      const topCardCampaignId =
        topRequest?.deck.campaignUuid ||
        topRequest?.deck.campaignId?.campaignId ||
        topRequest?.deck.deckKey;

      // 1. Identify certain holders (manually confirmed >= 0, or in the highest-priority campaign for this card)
      const heldByDeckKey: { [key: string]: number } = {};
      const uncertainByDeckKey: { [key: string]: number } = {};
      const ambiguousRequests: typeof requests = [];

      forEach(requests, req => {
        totalPhysicalRequested += req.physicalCopies;
        const manualVal = req.deck.confirmedSlots?.[canonicalCode];
        if (manualVal !== undefined && manualVal >= 0) {
          const held = Math.min(req.physicalCopies, manualVal, Math.max(0, remainingAvailable));
          heldByDeckKey[req.deck.deckKey] = held;
          remainingAvailable = Math.max(0, remainingAvailable - held);
          totalAllocated += held;
          if (held > 0) {
            activeClaimers.push(getDeckLabel(req.deck));
          }
        }
      });

      forEach(requests, req => {
        const manualVal = req.deck.confirmedSlots?.[canonicalCode];
        if (manualVal !== undefined && manualVal >= 0) {
          return;
        }
        const reqCampId = req.deck.campaignUuid || req.deck.campaignId?.campaignId || req.deck.deckKey;
        const isTopCampaignForCard = !!topCardCampaignId && reqCampId === topCardCampaignId;
        if (manualVal === undefined && isTopCampaignForCard) {
          const held = Math.min(req.physicalCopies, Math.max(0, remainingAvailable));
          heldByDeckKey[req.deck.deckKey] = held;
          remainingAvailable = Math.max(0, remainingAvailable - held);
          totalAllocated += held;
          if (held > 0) {
            activeClaimers.push(getDeckLabel(req.deck));
          }
        } else {
          ambiguousRequests.push(req);
        }
      });

      // 2. Evaluate remaining copies across older unconfirmed campaigns (or manually uncertain -1)
      const totalOlderNeeded = sumBy(ambiguousRequests, r => r.physicalCopies);
      const hasManualUncertain = !!find(ambiguousRequests, r => r.deck.confirmedSlots?.[canonicalCode] === -1);
      const isAmbiguousAcrossOlder =
        hasManualUncertain ||
        (ambiguousRequests.length >= 2 && remainingAvailable > 0 && remainingAvailable < totalOlderNeeded);

      const uncertainLabels: string[] = isAmbiguousAcrossOlder
        ? map(ambiguousRequests, r => getDeckLabel(r.deck))
        : [];

      if (isAmbiguousAcrossOlder) {
        const poolToShare = Math.max(hasManualUncertain ? 1 : 0, remainingAvailable);
        forEach(ambiguousRequests, req => {
          heldByDeckKey[req.deck.deckKey] = 0;
          uncertainByDeckKey[req.deck.deckKey] = Math.min(req.physicalCopies, poolToShare);
        });
        const allocatedFromPool = Math.min(remainingAvailable, totalOlderNeeded);
        totalAllocated += allocatedFromPool;
        remainingAvailable = Math.max(0, remainingAvailable - allocatedFromPool);
      } else {
        forEach(ambiguousRequests, req => {
          const held = Math.min(req.physicalCopies, Math.max(0, remainingAvailable));
          heldByDeckKey[req.deck.deckKey] = held;
          uncertainByDeckKey[req.deck.deckKey] = 0;
          remainingAvailable = Math.max(0, remainingAvailable - held);
          totalAllocated += held;
          if (held > 0) {
            activeClaimers.push(getDeckLabel(req.deck));
          }
        });
      }

      const holders: CardPhysicalHolder[] = map(requests, ({ deck, physicalCopies, targetCopies }) => {
        const heldCopies = heldByDeckKey[deck.deckKey] ?? 0;
        const uncertainCopies = uncertainByDeckKey[deck.deckKey] ?? 0;
        const borrowedCopies = Math.max(0, physicalCopies - heldCopies - uncertainCopies);
        const selfLabel = getDeckLabel(deck);
        const borrowedByDecks = borrowedCopies > 0
          ? filter(activeClaimers, c => c !== selfLabel)
          : [];
        const uncertainWithDecks = uncertainCopies > 0
          ? filter(uncertainLabels, l => l !== selfLabel)
          : [];

        return {
          deckKey: deck.deckKey,
          deckId: deck.deckId,
          deckName: deck.deck.name,
          investigatorCode: deck.investigatorCode,
          campaignId: deck.campaignId,
          campaignName: deck.campaignName,
          assembledAt: deck.assembledAt,
          campaignRecencyMs: deck.campaignRecencyMs,
          physicalCopies,
          targetCopies,
          heldCopies,
          uncertainCopies,
          uncertainWithDecks,
          borrowedCopies,
          borrowedByDecks,
          hasPendingUpgrade: physicalCopies !== targetCopies,
        };
      });

      result[canonicalCode] = {
        canonicalCode,
        totalOwned,
        inBinder: Math.max(0, totalOwned - totalAllocated),
        totalAllocated,
        totalPhysicalRequested,
        conflictCount: Math.max(0, totalPhysicalRequested - totalOwned),
        holders,
      };
    });

    return result;
  }, [
    mode,
    assembledDecksList,
    cardsMap,
    inCollection,
    ignoreCollection,
    packQuantities,
    printingOverrides,
  ]);

  return {
    mode,
    assembledDecksList,
    allTrackedDecks,
    allocationsByCanonicalCode,
    cardsMap,
    loading,
  };
}

/**
 * Returns physical allocation info for a single card (used in CardDetailView & CardSearchResult).
 */
export function useCardPhysicalAllocation(card: Card | undefined): CardPhysicalAllocation | undefined {
  const extraCards = useMemo(() => (card ? { [card.code]: card } : undefined), [card]);
  const { mode, allocationsByCanonicalCode } = usePhysicalCollectionAllocations(extraCards);
  const inCollection = useSelector(getPacksInCollection);
  const packQuantities = useSelector(getPackQuantities);
  const printingOverrides = useSelector(getCardPrintingOverrides);
  const ignoreCollection = useSettingValue('ignore_collection');

  return useMemo(() => {
    if (!card || mode === 'disabled') {
      return undefined;
    }
    const canonicalCode = getCanonicalCardCode(card);
    const existing = allocationsByCanonicalCode[canonicalCode];
    if (existing) {
      return existing;
    }
    const totalOwned = getCardOwnedCount(
      card,
      inCollection,
      ignoreCollection,
      packQuantities,
      printingOverrides
    );
    return {
      canonicalCode,
      totalOwned,
      inBinder: totalOwned,
      totalAllocated: 0,
      totalPhysicalRequested: 0,
      conflictCount: 0,
      holders: [],
    };
  }, [card, mode, allocationsByCanonicalCode, inCollection, ignoreCollection, packQuantities, printingOverrides]);
}

/**
 * Computes the 4-section physical assembly & upgrade checklist plan for a specific deck.
 */
export function useDeckPhysicalChecklistPlan(
  deckId: DeckId | undefined,
  currentSlots: Slots | undefined,
  extraCards?: CardsMap
): {
  plan: DeckPhysicalChecklistPlan;
  allocationsByCanonicalCode: { [canonicalCode: string]: CardPhysicalAllocation };
  cardsMap: CardsMap;
  loading: boolean;
} {
  const allDecks = useSelector(getAllDecks);
  const assembledDecks = useSelector(getAssembledDecks);
  const deckToCampaign = useSelector(getDeckToCampaignMap);
  const inCollection = useSelector(getPacksInCollection);
  const packQuantities = useSelector(getPackQuantities);
  const printingOverrides = useSelector(getCardPrintingOverrides);
  const ignoreCollection = useSettingValue('ignore_collection');

  const { mode, allTrackedDecks, allocationsByCanonicalCode, cardsMap: baseCardsMap, loading: baseLoading } = usePhysicalCollectionAllocations(extraCards);

  const { deck, deckKey, state, trackedDeck } = useMemo(() => {
    const resolved = resolveDeckByKeyOrId(deckId, allDecks, assembledDecks);
    const safeUuid = getSafeDeckUuid(deckId);
    const matchedTracked = find(allTrackedDecks, d =>
      (resolved.deckKey && d.deckKey === resolved.deckKey) ||
      (safeUuid && (d.deckKey === safeUuid || getSafeDeckUuid(d.deckId) === safeUuid)) ||
      (deckId?.serverId !== undefined && d.deckId.serverId === deckId.serverId)
    );
    const effectiveKey = matchedTracked?.deckKey || resolved.deckKey || safeUuid;
    const effectiveState = resolved.state || (effectiveKey ? assembledDecks[effectiveKey] : undefined);
    return {
      deck: resolved.deck || matchedTracked?.deck,
      deckKey: effectiveKey,
      state: effectiveState,
      trackedDeck: matchedTracked,
    };
  }, [deckId, allDecks, assembledDecks, allTrackedDecks]);

  const targetSlots = useMemo(
    () => normalizeSlots(currentSlots ?? deck?.slots ?? trackedDeck?.targetSlots ?? state?.physicalSlots),
    [currentSlots, deck?.slots, trackedDeck?.targetSlots, state?.physicalSlots]
  );
  const physicalSlots = useMemo(() => {
    if (state?.assembled && state?.physicalSlots && keys(state.physicalSlots).length > 0) {
      return normalizeSlots(state.physicalSlots);
    }
    return targetSlots;
  }, [state, targetSlots]);

  const deckCardCodes = useMemo(() => {
    const allCodes = uniq([...keys(targetSlots), ...keys(physicalSlots)]);
    if (!extraCards) {
      return allCodes;
    }
    return filter(allCodes, code => !extraCards[code]);
  }, [targetSlots, physicalSlots, extraCards]);

  const [deckCards, deckCardsLoading] = usePlayerCards(deckCardCodes, false, 0);

  const cardsMap = useMemo(() => ({
    ...baseCardsMap,
    ...(deckCards || {}),
    ...(extraCards || {}),
  }), [baseCardsMap, deckCards, extraCards]);

  const plan = useMemo((): DeckPhysicalChecklistPlan => {
    const safeUuid = getSafeDeckUuid(deckId);
    const campaign = safeUuid ? deckToCampaign[safeUuid] : undefined;
    const campaignStatus = campaign
      ? { archived: !!campaign.archived }
      : (trackedDeck?.campaignId ? { archived: trackedDeck.isArchivedCampaign } : undefined);
    const { tracked, assembled } = trackedDeck
      ? { tracked: trackedDeck.tracked, assembled: trackedDeck.assembled }
      : isDeckTrackedAndAssembled(mode, state, campaignStatus);
    const hasPendingUpgrade = assembled && !areSlotsEqual(physicalSlots, targetSlots);

    const toReturnToBinder: ChecklistCardQuantity[] = [];
    const toRetrieveFromOtherDecks: ChecklistRetrieveItem[] = [];
    const toTakeFromBinder: ChecklistCardQuantity[] = [];
    const alreadyInDeckbox: ChecklistCardQuantity[] = [];
    const missingFromCollection: ChecklistCardQuantity[] = [];

    // Group targetSlots and physicalSlots by canonicalCode while preserving the specific printing code used in the deck
    const canonicalGroup: {
      [canonicalCode: string]: {
        code: string;
        targetCount: number;
        physicalCount: number;
      };
    } = {};

    forEach(physicalSlots, (qty, code) => {
      const card = cardsMap[code];
      const canonicalCode = card ? getCanonicalCardCode(card) : code;
      if (!canonicalGroup[canonicalCode]) {
        canonicalGroup[canonicalCode] = { code, targetCount: 0, physicalCount: 0 };
      }
      canonicalGroup[canonicalCode].physicalCount += qty;
    });

    forEach(targetSlots, (qty, code) => {
      const card = cardsMap[code];
      const canonicalCode = card ? getCanonicalCardCode(card) : code;
      if (!canonicalGroup[canonicalCode]) {
        canonicalGroup[canonicalCode] = { code, targetCount: 0, physicalCount: 0 };
      } else {
        canonicalGroup[canonicalCode].code = code;
      }
      canonicalGroup[canonicalCode].targetCount += qty;
    });

    const currentCampaignUuid = trackedDeck?.campaignUuid || campaign?.uuid || state?.campaignId?.campaignId;
    let totalTargetCount = 0;
    let inDeckboxCount = 0;
    let uncertainCount = 0;
    let borrowedFromSelfCount = 0;

    forEach(canonicalGroup, ({ code, targetCount }, canonicalCode) => {
      totalTargetCount += targetCount;
      const card = cardsMap[code] || cardsMap[canonicalCode];
      const allocation = allocationsByCanonicalCode[canonicalCode];
      const totalOwned = allocation
        ? allocation.totalOwned
        : getCardOwnedCount(card, inCollection, ignoreCollection, packQuantities, printingOverrides);

      const selfHolder = allocation?.holders.find(h => h.deckKey === deckKey);
      const heldBySelfNow = assembled ? (selfHolder?.heldCopies ?? 0) : 0;
      const uncertainSelfNow = assembled ? (selfHolder?.uncertainCopies ?? 0) : 0;
      uncertainCount += uncertainSelfNow;
      borrowedFromSelfCount += assembled ? (selfHolder?.borrowedCopies ?? 0) : 0;
      inDeckboxCount += Math.min(targetCount, heldBySelfNow);

      const otherHolders = filter(
        allocation?.holders || [],
        h => h.deckKey !== deckKey && (h.heldCopies > 0 || h.uncertainCopies > 0)
      );
      const otherCampaignHolders = currentCampaignUuid
        ? filter(otherHolders, h => h.campaignId?.campaignId !== currentCampaignUuid)
        : otherHolders;
      const inBinderNow = allocation
        ? allocation.inBinder
        : Math.max(0, totalOwned - heldBySelfNow - sumBy(otherHolders, h => h.heldCopies));

      if (heldBySelfNow > targetCount) {
        if (targetCount > 0) {
          alreadyInDeckbox.push({
            code,
            canonicalCode,
            count: targetCount,
          });
        }
        toReturnToBinder.push({
          code,
          canonicalCode,
          count: heldBySelfNow - targetCount,
        });
      } else {
        if (heldBySelfNow > 0) {
          alreadyInDeckbox.push({
            code,
            canonicalCode,
            count: heldBySelfNow,
          });
        }
        let needed = targetCount - heldBySelfNow;
        if (needed > 0 && inBinderNow > 0) {
          const fromBinder = Math.min(needed, inBinderNow);
          toTakeFromBinder.push({
            code,
            canonicalCode,
            count: fromBinder,
          });
          needed -= fromBinder;
        }
        if (needed > 0 && otherCampaignHolders.length > 0) {
          // Retrieve from oldest assembled campaigns/decks in OTHER campaigns first (never from the same campaign)
          const sortedOtherHolders = sortBy(
            otherCampaignHolders,
            h => (h.campaignRecencyMs && h.campaignRecencyMs > 0 ? h.campaignRecencyMs : parseTimestampMs(h.assembledAt)),
            h => parseTimestampMs(h.assembledAt)
          );
          forEach(sortedOtherHolders, holder => {
            if (needed <= 0) {
              return;
            }
            const availableInHolder = holder.heldCopies > 0 ? holder.heldCopies : holder.uncertainCopies;
            const take = Math.min(needed, availableInHolder);
            if (take > 0) {
              const uncertainSuffix = holder.uncertainCopies > 0 && holder.heldCopies === 0
                ? (holder.uncertainWithDecks.length > 0
                    ? ` (incerta — ou em ${holder.uncertainWithDecks.join(' / ')})`
                    : ' (incerta)')
                : '';
              toRetrieveFromOtherDecks.push({
                code,
                canonicalCode,
                count: take,
                fromDeckKey: holder.deckKey,
                fromDeckId: holder.deckId,
                fromDeckName: `${holder.deckName}${uncertainSuffix}`,
                fromInvestigatorCode: holder.investigatorCode,
                fromCampaignName: holder.campaignName,
              });
              needed -= take;
            }
          });
        }
        if (needed > 0) {
          missingFromCollection.push({
            code,
            canonicalCode,
            count: needed,
          });
        }
      }
    });

    return {
      deckKey,
      tracked,
      assembled,
      assembledAt: state?.assembledAt || trackedDeck?.assembledAt,
      hasPendingUpgrade,
      totalTargetCount,
      inDeckboxCount,
      uncertainCount,
      borrowedFromSelfCount,
      toReturnToBinder,
      toRetrieveFromOtherDecks,
      toTakeFromBinder,
      alreadyInDeckbox,
      missingFromCollection,
    };
  }, [
    deckId,
    deckKey,
    state,
    trackedDeck,
    mode,
    deckToCampaign,
    physicalSlots,
    targetSlots,
    cardsMap,
    allocationsByCanonicalCode,
    inCollection,
    ignoreCollection,
    packQuantities,
    printingOverrides,
  ]);

  return {
    plan,
    allocationsByCanonicalCode,
    cardsMap,
    loading: baseLoading || deckCardsLoading,
  };
}
