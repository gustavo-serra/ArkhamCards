import { forEach } from 'lodash';
import {
  AssembledDeckState,
  CONFIRM_MULTIPLE_PHYSICAL_DECKS_ASSEMBLY,
  CONFIRM_PHYSICAL_DECK_ASSEMBLY,
  DISASSEMBLE_CAMPAIGN_DECKS,
  DISASSEMBLE_PHYSICAL_DECK,
  PhysicalCollectionActions,
  PhysicalCollectionMode,
  PhysicalDeckAssemblyEntry,
  SET_DECK_PHYSICAL_TRACKING,
  SET_PHYSICAL_COLLECTION_MODE,
} from '@actions/types';

export interface PhysicalCollectionState {
  mode: PhysicalCollectionMode;
  assembledDecks: {
    [deckKey: string]: AssembledDeckState | undefined;
  };
}

const DEFAULT_PHYSICAL_COLLECTION_STATE: PhysicalCollectionState = {
  mode: 'manual',
  assembledDecks: {},
};

function toAssembledDeckState(
  entry: PhysicalDeckAssemblyEntry,
  existing?: AssembledDeckState
): AssembledDeckState {
  return {
    deckKey: entry.deckKey,
    campaignId: entry.campaignId || existing?.campaignId,
    campaignName: entry.campaignName || existing?.campaignName,
    investigatorCode: entry.investigatorCode || existing?.investigatorCode || '',
    deckId: entry.deckId,
    deckName: entry.deckName || existing?.deckName,
    tracked: true,
    assembled: true,
    physicalSlots: { ...entry.physicalSlots },
    assembledAt: entry.assembledAt,
  };
}

export default function physicalCollection(
  state: PhysicalCollectionState = DEFAULT_PHYSICAL_COLLECTION_STATE,
  action: PhysicalCollectionActions
): PhysicalCollectionState {
  switch (action.type) {
    case SET_PHYSICAL_COLLECTION_MODE:
      return {
        ...state,
        mode: action.mode,
      };
    case CONFIRM_PHYSICAL_DECK_ASSEMBLY: {
      const nextDecks = { ...(state.assembledDecks || {}) };
      const reclaimedCodes = new Set<string>([
        ...Object.keys(action.physicalSlots || {}),
        ...(action.reclaimedCanonicalCodes || []),
      ]);
      forEach(nextDecks, (deckState, key) => {
        if (key !== action.deckKey && deckState?.confirmedSlots) {
          let changed = false;
          const nextConfirmed = { ...deckState.confirmedSlots };
          reclaimedCodes.forEach(code => {
            if (nextConfirmed[code] !== undefined) {
              delete nextConfirmed[code];
              changed = true;
            }
          });
          if (changed) {
            nextDecks[key] = {
              ...deckState,
              confirmedSlots: nextConfirmed,
            };
          }
        }
      });
      nextDecks[action.deckKey] = toAssembledDeckState(action, nextDecks[action.deckKey]);
      return {
        ...state,
        assembledDecks: nextDecks,
      };
    }
    case CONFIRM_MULTIPLE_PHYSICAL_DECKS_ASSEMBLY: {
      const nextDecks = { ...(state.assembledDecks || {}) };
      forEach(action.decks, entry => {
        nextDecks[entry.deckKey] = toAssembledDeckState(entry, nextDecks[entry.deckKey]);
      });
      return {
        ...state,
        assembledDecks: nextDecks,
      };
    }
    case DISASSEMBLE_PHYSICAL_DECK: {
      const nextDecks = { ...(state.assembledDecks || {}) };
      const existing = nextDecks[action.deckKey];
      if (existing) {
        nextDecks[action.deckKey] = {
          ...existing,
          assembled: false,
          physicalSlots: {},
        };
      }
      return {
        ...state,
        assembledDecks: nextDecks,
      };
    }
    case SET_DECK_PHYSICAL_TRACKING: {
      const nextDecks = { ...(state.assembledDecks || {}) };
      const existing = nextDecks[action.deckKey];
      if (existing) {
        nextDecks[action.deckKey] = {
          ...existing,
          tracked: action.tracked,
          assembled: action.tracked ? existing.assembled : false,
          physicalSlots: action.tracked ? existing.physicalSlots : {},
        };
      } else if (action.deckId && action.investigatorCode) {
        nextDecks[action.deckKey] = {
          deckKey: action.deckKey,
          campaignId: action.campaignId,
          investigatorCode: action.investigatorCode,
          deckId: action.deckId,
          tracked: action.tracked,
          assembled: false,
          physicalSlots: {},
          assembledAt: new Date(0).toISOString(),
        };
      }
      return {
        ...state,
        assembledDecks: nextDecks,
      };
    }
    case DISASSEMBLE_CAMPAIGN_DECKS: {
      const nextDecks = { ...(state.assembledDecks || {}) };
      forEach(nextDecks, (deckState, key) => {
        if (deckState && deckState.campaignId?.campaignId === action.campaignId.campaignId) {
          nextDecks[key] = {
            ...deckState,
            assembled: false,
            physicalSlots: {},
            confirmedSlots: {},
          };
        }
      });
      return {
        ...state,
        assembledDecks: nextDecks,
      };
    }
    case 'SET_DECK_CARD_PHYSICAL_POSSESSION': {
      const nextDecks = { ...(state.assembledDecks || {}) };
      const existing = nextDecks[action.deckKey];
      const nextConfirmed = { ...(existing?.confirmedSlots || {}) };
      if (action.heldCopies === undefined) {
        delete nextConfirmed[action.canonicalCode];
      } else {
        nextConfirmed[action.canonicalCode] = action.heldCopies;
      }
      nextDecks[action.deckKey] = existing
        ? {
            ...existing,
            confirmedSlots: nextConfirmed,
          }
        : {
            deckKey: action.deckKey,
            investigatorCode: '',
            deckId: {
              id: undefined,
              arkhamdb_user: undefined,
              local: true,
              uuid: action.deckKey,
            },
            tracked: true,
            assembled: true,
            physicalSlots: {},
            confirmedSlots: nextConfirmed,
            assembledAt: new Date(0).toISOString(),
          };
      return {
        ...state,
        assembledDecks: nextDecks,
      };
    }
    default:
      return state;
  }
}
