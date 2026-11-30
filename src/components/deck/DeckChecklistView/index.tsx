import React, { useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { Alert, AlertButton, Text, View, StyleSheet, ScrollView } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { t } from 'ttag';
import { useKeepAwake } from 'expo-keep-awake';
import { filter, find, groupBy, map } from 'lodash';
import MaterialCommunityIcons from '@react-native-vector-icons/material-design-icons';

import { TouchableOpacity } from '@components/core/Touchables';
import { Slots, SortType, DeckId, CampaignId } from '@actions/types';
import {
  confirmPhysicalDeckAssembly,
  disassemblePhysicalDeck,
  setDeckCardPhysicalPossession,
  setDeckPhysicalTracking,
} from '@actions';
import { AppState, getCardSort } from '@reducers';
import { resetDeckChecklist } from '@components/deck/actions';
import CardSearchResult from '@components/cardlist/CardSearchResult';
import DbCardResultList from '@components/cardlist/CardSearchResultsComponent/DbCardResultList';
import { useSortDialog } from '@components/cardlist/CardSortDialog';
import { CardsMap, InvestigatorChoice } from '@data/types/Card';
import { getCanonicalCardCode } from '@data/types/cardHelpers';
import COLORS from '@styles/colors';
import space, { m, s, xs } from '@styles/space';
import StyleContext from '@styles/StyleContext';
import { ParsedDeckResults, useParsedDeck } from '@components/deck/hooks';
import { useInvestigatorChoice } from '@components/card/useSingleCard';
import { useCampaignDeck } from '@data/hooks';
import { NOTCH_BOTTOM_PADDING } from '@styles/sizes';
import { updateCardSorts } from '@components/filter/actions';
import { DeckEditContext, ParsedDeckContextProvider, useChecklistCount, useDeckSlotCount } from '../DeckEditContext';
import { RootStackParamList } from '@navigation/types';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import HeaderButton from '@components/core/HeaderButton';
import { ListCard } from '@data/types/ListCard';
import {
  CardPhysicalHolder,
  ChecklistCardQuantity,
  ChecklistRetrieveItem,
  getSafeDeckUuid,
  useDeckPhysicalChecklistPlan,
} from '@components/deck/usePhysicalCollectionTracker';
import LatestDeckT from '@data/interfaces/LatestDeckT';

export interface DeckChecklistProps {
  id: DeckId;
  slots: Slots;
  campaignId?: CampaignId;
  tabooSetOverride?: number;
}

function formatChecklistCardName(code: string, cardsMap: CardsMap): string {
  const card = cardsMap[code];
  if (!card) {
    return code;
  }
  const xpSuffix = card.xp && card.xp > 0 ? ` (${card.xp})` : '';
  return `${card.name}${xpSuffix}`;
}

function ChecklistSectionBlock({
  title,
  items,
  cardsMap,
  emptyText,
}: {
  title: string;
  items: ChecklistCardQuantity[];
  cardsMap: CardsMap;
  emptyText: string;
}) {
  const { typography, colors } = useContext(StyleContext);
  return (
    <View style={[styles.guideSection, { borderColor: colors.L10 }]}>
      <Text style={[typography.small, typography.bold, { color: colors.darkText }]}>
        { title } ({ items.reduce((acc, item) => acc + item.count, 0) })
      </Text>
      { items.length === 0 ? (
        <Text style={[typography.small, { color: colors.M, marginTop: 2 }]}>
          { emptyText }
        </Text>
      ) : (
        map(items, item => (
          <Text key={item.code} style={[typography.small, { color: colors.darkText, marginTop: 2 }]}>
            • { item.count }x { formatChecklistCardName(item.code, cardsMap) }
          </Text>
        ))
      ) }
    </View>
  );
}

function ChecklistRetrieveSectionBlock({
  items,
  cardsMap,
}: {
  items: ChecklistRetrieveItem[];
  cardsMap: CardsMap;
}) {
  const { typography, colors } = useContext(StyleContext);
  const grouped = useMemo(() => {
    return groupBy(items, item =>
      item.fromCampaignName
        ? `${item.fromDeckName} (${item.fromCampaignName})`
        : item.fromDeckName
    );
  }, [items]);
  const totalCount = useMemo(() => items.reduce((acc, item) => acc + item.count, 0), [items]);

  return (
    <View style={[styles.guideSection, { borderColor: colors.L10 }]}>
      <Text style={[typography.small, typography.bold, { color: colors.darkText }]}>
        { t`Retrieve from Other Decks` } ({ totalCount })
      </Text>
      { items.length === 0 ? (
        <Text style={[typography.small, { color: colors.M, marginTop: 2 }]}>
          { t`No cards need to be retrieved from another deck.` }
        </Text>
      ) : (
        map(grouped, (groupItems, sourceLabel) => (
          <View key={sourceLabel} style={space.marginTopXs}>
            <Text style={[typography.small, typography.bold, { color: colors.M }]}>
              { t`From:` } { sourceLabel }
            </Text>
            { map(groupItems, item => (
              <Text
                key={`${item.fromDeckKey}-${item.code}`}
                style={[typography.small, { color: colors.darkText, marginLeft: s, marginTop: 1 }]}
              >
                • { item.count }x { formatChecklistCardName(item.code, cardsMap) }
              </Text>
            )) }
          </View>
        ))
      ) }
    </View>
  );
}

interface CardSourceHint {
  canonicalCode: string;
  icon: 'archive-outline' | 'swap-horizontal' | 'help-circle-outline' | 'alert-circle-outline';
  isWarning: boolean;
  label: string;
  canPickSource: boolean;
  candidateHolders: CardPhysicalHolder[];
  heldBySelfNow: number;
  targetCount: number;
}

function ChecklistCard({
  id,
  card,
  pressCard,
  sourceHint,
  onPickSource,
}: {
  id: string;
  card: ListCard;
  pressCard: (code: string, card: ListCard) => void;
  sourceHint?: CardSourceHint;
  onPickSource?: (card: ListCard, hint: CardSourceHint) => void;
}) {
  const { colors, typography } = useContext(StyleContext);
  const { checklist, toggleValue } = useChecklistCount(card.code);
  const [count] = useDeckSlotCount(card.code);
  const handlePickSource = useCallback(() => {
    if (sourceHint && onPickSource) {
      onPickSource(card, sourceHint);
    }
  }, [card, sourceHint, onPickSource]);

  return (
    <View>
      <CardSearchResult
        card={card}
        onPressId={pressCard}
        id={id}
        backgroundColor="transparent"
        control={{
          type: 'count_with_toggle',
          count,
          values: checklist,
          toggleValue,
        }}
      />
      { !!sourceHint && (
        sourceHint.canPickSource ? (
          <TouchableOpacity
            style={[styles.sourceHintRow, { borderBottomColor: colors.L15 }]}
            onPress={handlePickSource}
          >
            <MaterialCommunityIcons
              name={sourceHint.icon}
              size={14}
              color={sourceHint.isWarning ? colors.warn : colors.M}
            />
            <Text
              style={[
                typography.small,
                styles.sourceHintText,
                { color: sourceHint.isWarning ? colors.warn : colors.M },
              ]}
              numberOfLines={2}
            >
              { sourceHint.label }
            </Text>
            <MaterialCommunityIcons name="chevron-right" size={14} color={colors.M} />
          </TouchableOpacity>
        ) : (
          <View style={[styles.sourceHintRow, { borderBottomColor: colors.L15 }]}>
            <MaterialCommunityIcons
              name={sourceHint.icon}
              size={14}
              color={sourceHint.isWarning ? colors.warn : colors.M}
            />
            <Text
              style={[
                typography.small,
                styles.sourceHintText,
                { color: sourceHint.isWarning ? colors.warn : colors.M },
              ]}
              numberOfLines={2}
            >
              { sourceHint.label }
            </Text>
          </View>
        )
      ) }
    </View>
  );
}

function DeckChecklistView({
  id,
  campaignId,
  parsedDeck,
  campaignDeck,
  routeSlots,
  investigator,
}: {
  id: DeckId;
  campaignId?: CampaignId;
  parsedDeck: ParsedDeckResults;
  campaignDeck: LatestDeckT | undefined;
  routeSlots: Slots | undefined;
  investigator: InvestigatorChoice | undefined;
}) {
  const navigation = useNavigation();
  const { backgroundStyle, colors, typography, fontScale, width } = useContext(StyleContext);
  const { checklist } = useContext(DeckEditContext);
  const [guideExpanded, setGuideExpanded] = useState(false);

  const dispatch = useDispatch();
  const effectiveDeckId = campaignDeck?.id || id;
  const currentSlots =
    parsedDeck.deckEdits?.slots ??
    parsedDeck.deck?.slots ??
    campaignDeck?.deck.slots ??
    routeSlots;
  const { plan, allocationsByCanonicalCode, cardsMap } = useDeckPhysicalChecklistPlan(effectiveDeckId, currentSlots, parsedDeck.cards);
  const effectiveDeckKey = plan.deckKey || getSafeDeckUuid(effectiveDeckId);
  const currentCampaignUuid = campaignId?.campaignId || campaignDeck?.campaign?.id?.campaignId;

  const handleConfirmAssembly = useCallback(() => {
    if (!effectiveDeckKey) {
      return;
    }
    const slotsToAssemble = currentSlots ?? {};
    const reclaimedCanonicalCodes = Object.keys(slotsToAssemble).map(code => {
      const card = cardsMap[code];
      return card ? getCanonicalCardCode(card) : code;
    });
    dispatch(
      confirmPhysicalDeckAssembly({
        deckKey: effectiveDeckKey,
        campaignId: campaignId || campaignDeck?.campaign?.id,
        campaignName: campaignDeck?.campaign?.name,
        investigatorCode:
          parsedDeck.deck?.investigator_code ||
          campaignDeck?.investigator ||
          investigator?.front.code ||
          '',
        deckId: effectiveDeckId,
        deckName:
          parsedDeck.deckEdits?.nameChange ||
          parsedDeck.deck?.name ||
          campaignDeck?.name,
        physicalSlots: slotsToAssemble,
        reclaimedCanonicalCodes,
        assembledAt: new Date().toISOString(),
      })
    );
  }, [
    dispatch,
    effectiveDeckKey,
    campaignId,
    campaignDeck,
    parsedDeck.deck?.investigator_code,
    parsedDeck.deck?.name,
    parsedDeck.deckEdits?.nameChange,
    investigator?.front.code,
    effectiveDeckId,
    currentSlots,
    cardsMap,
  ]);

  const handleDisassemble = useCallback(() => {
    if (!effectiveDeckKey) {
      return;
    }
    dispatch(
      setDeckPhysicalTracking({
        deckKey: effectiveDeckKey,
        tracked: true,
        campaignId: campaignId || campaignDeck?.campaign?.id,
        investigatorCode:
          parsedDeck.deck?.investigator_code ||
          campaignDeck?.investigator ||
          investigator?.front.code ||
          '',
        deckId: effectiveDeckId,
      })
    );
    dispatch(disassemblePhysicalDeck(effectiveDeckKey));
  }, [
    dispatch,
    effectiveDeckKey,
    campaignId,
    campaignDeck,
    parsedDeck.deck?.investigator_code,
    investigator?.front.code,
    effectiveDeckId,
  ]);

  const toggleGuide = useCallback(() => {
    setGuideExpanded(prev => !prev);
  }, []);

  const sortSelector = useCallback((state: AppState) => getCardSort(state, 'checklist', false), []);
  const sorts = useSelector(sortSelector);
  const setSorts = useCallback((sorts: SortType[]) => {
    dispatch(updateCardSorts(sorts, 'checklist', false));
  }, [dispatch]);
  const hasCheckedItems = useMemo(() => {
    return !!checklist && !!find(Object.values(checklist), f => !!f?.length);
  }, [checklist]);
  const [sortDialog, showSortDialog] = useSortDialog(setSorts, sorts, false);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderButton
          iconName="sort"
          color={COLORS.white}
          accessibilityLabel={t`Sort`}
          onPress={showSortDialog}
        />
      ),
    });
  }, [navigation, showSortDialog]);

  const cardSourceHintsByCanonical = useMemo(() => {
    const hints: { [canonicalCode: string]: CardSourceHint | undefined } = {};
    const binderByCanonical: { [canonicalCode: string]: number } = {};
    const missingByCanonical: { [canonicalCode: string]: number } = {};
    const retrieveByCanonical: { [canonicalCode: string]: ChecklistRetrieveItem[] } = {};

    plan.toTakeFromBinder.forEach(item => {
      binderByCanonical[item.canonicalCode] = (binderByCanonical[item.canonicalCode] || 0) + item.count;
    });
    plan.missingFromCollection.forEach(item => {
      missingByCanonical[item.canonicalCode] = (missingByCanonical[item.canonicalCode] || 0) + item.count;
    });
    plan.toRetrieveFromOtherDecks.forEach(item => {
      if (!retrieveByCanonical[item.canonicalCode]) {
        retrieveByCanonical[item.canonicalCode] = [];
      }
      retrieveByCanonical[item.canonicalCode].push(item);
    });

    const allCodes = new Set<string>([
      ...Object.keys(binderByCanonical),
      ...Object.keys(missingByCanonical),
      ...Object.keys(retrieveByCanonical),
      ...Object.keys(currentSlots || {}).map(code => {
        const c = cardsMap[code];
        return c ? getCanonicalCardCode(c) : code;
      }),
    ]);

    allCodes.forEach(canonicalCode => {
      const allocation = allocationsByCanonicalCode[canonicalCode];
      const selfHolder = allocation?.holders.find(h => h.deckKey === effectiveDeckKey);
      const heldBySelfNow = plan.assembled ? (selfHolder?.heldCopies ?? 0) : 0;
      const uncertainSelfNow = plan.assembled ? (selfHolder?.uncertainCopies ?? 0) : 0;
      const binderQty = binderByCanonical[canonicalCode] || 0;
      const missingQty = missingByCanonical[canonicalCode] || 0;
      const retrieveItems = retrieveByCanonical[canonicalCode] || [];

      if (binderQty === 0 && missingQty === 0 && retrieveItems.length === 0 && uncertainSelfNow === 0) {
        return;
      }

      const candidateHolders = filter(
        allocation?.holders || [],
        h =>
          h.deckKey !== effectiveDeckKey &&
          (!currentCampaignUuid || h.campaignId?.campaignId !== currentCampaignUuid) &&
          (h.heldCopies > 0 || h.uncertainCopies > 0)
      );

      const parts: string[] = [];
      let icon: CardSourceHint['icon'] = 'archive-outline';
      let isWarning = false;

      if (uncertainSelfNow > 0 && retrieveItems.length === 0) {
        const otherLabels = selfHolder?.uncertainWithDecks || [];
        parts.push(
          otherLabels.length > 0
            ? t`${uncertainSelfNow}x uncertain (here or in ${otherLabels.join(' / ')})`
            : t`${uncertainSelfNow}x uncertain physical location`
        );
        icon = 'help-circle-outline';
        isWarning = true;
      }

      if (retrieveItems.length > 0) {
        const retrieveLabels = retrieveItems.map(item => {
          const source = item.fromCampaignName
            ? `${item.fromDeckName} (${item.fromCampaignName})`
            : item.fromDeckName;
          return t`${item.count}x from ${source}`;
        });
        parts.push(retrieveLabels.join(' · '));
        const hasUncertainRetrieve = retrieveItems.some(item => item.fromDeckName.includes('('));
        icon = hasUncertainRetrieve ? 'help-circle-outline' : 'swap-horizontal';
        isWarning = hasUncertainRetrieve;
      }

      if (binderQty > 0) {
        parts.push(t`${binderQty}x from binder`);
      }

      if (missingQty > 0) {
        parts.push(t`${missingQty}x missing from collection`);
        if (retrieveItems.length === 0 && binderQty === 0) {
          icon = 'alert-circle-outline';
          isWarning = true;
        }
      }

      const targetCount = selfHolder?.targetCopies || (heldBySelfNow + binderQty + missingQty + retrieveItems.reduce((a, b) => a + b.count, 0));

      hints[canonicalCode] = {
        canonicalCode,
        icon,
        isWarning,
        label: parts.join(' · '),
        canPickSource: plan.assembled && (candidateHolders.length > 0 || uncertainSelfNow > 0),
        candidateHolders,
        heldBySelfNow,
        targetCount,
      };
    });

    return hints;
  }, [plan, allocationsByCanonicalCode, cardsMap, currentSlots, effectiveDeckKey, currentCampaignUuid]);

  const handlePickSource = useCallback((card: ListCard, hint: CardSourceHint) => {
    if (!effectiveDeckKey) {
      return;
    }
    const buttons: AlertButton[] = [];
    const neededNow = Math.max(1, hint.targetCount - hint.heldBySelfNow);

    hint.candidateHolders.forEach(holder => {
      const label = holder.campaignName
        ? `${holder.deckName} (${holder.campaignName})`
        : holder.deckName;
      const availableInHolder = holder.heldCopies > 0 ? holder.heldCopies : holder.uncertainCopies;
      const take = Math.min(neededNow, Math.max(1, availableInHolder));
      buttons.push({
        text: t`Took from ${label}`,
        onPress: () => {
          dispatch(
            setDeckCardPhysicalPossession(
              holder.deckKey,
              hint.canonicalCode,
              Math.max(0, availableInHolder - take)
            )
          );
          dispatch(
            setDeckCardPhysicalPossession(
              effectiveDeckKey,
              hint.canonicalCode,
              Math.min(hint.targetCount, hint.heldBySelfNow + take)
            )
          );
        },
      });
    });

    buttons.push({
      text: t`Confirm in this deckbox (from binder / already here)`,
      onPress: () => {
        dispatch(
          setDeckCardPhysicalPossession(
            effectiveDeckKey,
            hint.canonicalCode,
            hint.targetCount
          )
        );
      },
    });

    buttons.push({
      text: t`Leave as uncertain`,
      onPress: () => {
        dispatch(
          setDeckCardPhysicalPossession(
            effectiveDeckKey,
            hint.canonicalCode,
            -1
          )
        );
      },
    });

    buttons.push({
      text: t`Cancel`,
      style: 'cancel',
    });

    Alert.alert(
      card.name,
      t`Where did you take the physical copy from?`,
      buttons
    );
  }, [dispatch, effectiveDeckKey]);

  const renderCard = useCallback((card: ListCard, cardId: string, onPressId: (id: string, card: ListCard) => void) => {
    const fullCard = cardsMap[card.code];
    const canonicalCode = fullCard ? getCanonicalCardCode(fullCard) : card.code;
    return (
      <ChecklistCard
        key={card.code}
        id={cardId}
        card={card}
        pressCard={onPressId}
        sourceHint={cardSourceHintsByCanonical[canonicalCode]}
        onPickSource={handlePickSource}
      />
    );
  }, [cardsMap, cardSourceHintsByCanonical, handlePickSource]);

  const clearChecklist = useCallback(() => {
    dispatch(resetDeckChecklist(effectiveDeckId));
  }, [dispatch, effectiveDeckId]);

  const [headerItems, headerHeight] = useMemo(() => {
    return [
      [(
        <View style={[space.paddingM, styles.headerRow, { width }]} key="header">
          <TouchableOpacity onPress={clearChecklist} disabled={!hasCheckedItems}>
            <Text style={[typography.text, hasCheckedItems ? typography.light : { color: colors.L10 }]}>
              { t`Clear` }
            </Text>
          </TouchableOpacity>
        </View>
      )],
      m * 2 + 22 * fontScale,
    ];
  }, [hasCheckedItems, typography, colors, fontScale, clearChecklist, width]);
  useKeepAwake();

  const statusText = useMemo(() => {
    if (!plan.assembled) {
      return t`Deck not yet physically assembled`;
    }
    if (plan.hasPendingUpgrade) {
      return t`Pending Physical Upgrade (${plan.inDeckboxCount}/${plan.totalTargetCount} in deckbox)`;
    }
    if (plan.borrowedFromSelfCount > 0 || plan.uncertainCount > 0) {
      if (plan.uncertainCount > 0 && plan.borrowedFromSelfCount > 0) {
        return t`${plan.inDeckboxCount}/${plan.totalTargetCount} in deckbox · ${plan.borrowedFromSelfCount} missing · ${plan.uncertainCount} uncertain`;
      }
      if (plan.uncertainCount > 0) {
        return t`${plan.inDeckboxCount}/${plan.totalTargetCount} in deckbox · ${plan.uncertainCount} uncertain (check deckboxes)`;
      }
      return t`${plan.inDeckboxCount}/${plan.totalTargetCount} in deckbox · ${plan.borrowedFromSelfCount} missing (in newer campaign)`;
    }
    return t`Physically Assembled in Deckbox (${plan.inDeckboxCount}/${plan.totalTargetCount})`;
  }, [plan.assembled, plan.hasPendingUpgrade, plan.inDeckboxCount, plan.totalTargetCount, plan.borrowedFromSelfCount, plan.uncertainCount]);

  return (
    <View style={[backgroundStyle, { flex: 1 }]}>
      <View style={[styles.assistantPanel, { backgroundColor: colors.L20, borderBottomColor: colors.L10 }]}>
        <Text style={[typography.small, typography.bold, { color: colors.darkText }]}>
          { t`Physical Collection Assistant (Deckbox)` }
        </Text>
        <Text style={[typography.small, { color: colors.M, marginTop: 2 }]}>
          { statusText }
        </Text>
        <View style={[styles.actionButtonsRow, space.marginTopXs]}>
          { !plan.assembled && (
            <TouchableOpacity
              style={[styles.primaryButton, { backgroundColor: colors.M }]}
              onPress={handleConfirmAssembly}
            >
              <Text style={[typography.small, typography.bold, { color: COLORS.white }]}>
                { t`Confirm Physical Assembly` }
              </Text>
            </TouchableOpacity>
          ) }
          { plan.assembled && plan.hasPendingUpgrade && (
            <>
              <TouchableOpacity
                style={[styles.primaryButton, { backgroundColor: colors.upgrade }]}
                onPress={handleConfirmAssembly}
              >
                <Text style={[typography.small, typography.bold, { color: COLORS.D30 }]}>
                  { t`Confirm Card Swap (Update Deckbox)` }
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.secondaryButton, { borderColor: colors.M }]}
                onPress={handleDisassemble}
              >
                <Text style={[typography.small, { color: colors.darkText }]}>
                  { t`Disassemble Deck` }
                </Text>
              </TouchableOpacity>
            </>
          ) }
          { plan.assembled && !plan.hasPendingUpgrade && (
            <>
              <TouchableOpacity
                style={[styles.primaryButton, { backgroundColor: colors.M }]}
                onPress={handleConfirmAssembly}
              >
                <Text style={[typography.small, typography.bold, { color: COLORS.white }]}>
                  { t`Update Physical Possession (Reclaim Borrowed)` }
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.secondaryButton, { borderColor: colors.M }]}
                onPress={handleDisassemble}
              >
                <Text style={[typography.small, { color: colors.darkText }]}>
                  { t`Disassemble Deck (Return to Binder)` }
                </Text>
              </TouchableOpacity>
            </>
          ) }
        </View>
        <TouchableOpacity style={styles.toggleGuideButton} onPress={toggleGuide}>
          <View style={styles.toggleGuideRow}>
            <MaterialCommunityIcons
              name={guideExpanded ? 'chevron-up' : 'chevron-down'}
              size={16}
              color={colors.M}
            />
            <Text style={[typography.small, typography.bold, { color: colors.M, marginLeft: 4 }]}>
              { guideExpanded
                ? t`Hide Physical Assembly / Swap Guide`
                : t`View Physical Assembly / Swap Guide` }
            </Text>
          </View>
        </TouchableOpacity>
        { guideExpanded && (
          <ScrollView style={styles.guideScroll} nestedScrollEnabled>
            <ChecklistSectionBlock
              title={t`Remove from Deckbox (Return to Binder)`}
              items={plan.toReturnToBinder}
              cardsMap={cardsMap}
              emptyText={t`No cards need to be returned to the binder.`}
            />
            <ChecklistRetrieveSectionBlock
              items={plan.toRetrieveFromOtherDecks}
              cardsMap={cardsMap}
            />
            <ChecklistSectionBlock
              title={t`Take from Binder / Box`}
              items={plan.toTakeFromBinder}
              cardsMap={cardsMap}
              emptyText={t`No cards need to be taken from the binder.`}
            />
            <ChecklistSectionBlock
              title={t`Already in Deckbox`}
              items={plan.alreadyInDeckbox}
              cardsMap={cardsMap}
              emptyText={t`No cards from this deck are in the deckbox yet.`}
            />
            { plan.missingFromCollection.length > 0 && (
              <ChecklistSectionBlock
                title={t`Missing from Physical Collection`}
                items={plan.missingFromCollection}
                cardsMap={cardsMap}
                emptyText=""
              />
            ) }
          </ScrollView>
        ) }
      </View>
      <DbCardResultList
        deck={parsedDeck.deckT || campaignDeck}
        filterId={effectiveDeckId.uuid}
        investigator={investigator}
        sorts={sorts}
        headerItems={headerItems}
        headerHeight={headerHeight}
        renderCard={renderCard}
        noSearch
        specialMode="checklist"
        currentDeckOnly
        footerPadding={NOTCH_BOTTOM_PADDING}
      />
      { sortDialog }
    </View>
  );
}

function DeckChecklistViewWrapper() {
  const route = useRoute<RouteProp<RootStackParamList, 'Deck.Checklist'>>();
  const { campaignId, id, slots } = route.params;

  const deck = useCampaignDeck(id, campaignId);
  const parsedDeck = useParsedDeck(id);
  const deckEdits = parsedDeck?.deckEdits;
  const investigator = useInvestigatorChoice(deck?.investigator, deckEdits?.meta, deckEdits?.tabooSetChange || deck?.deck.taboo_id);

  return (
    <ParsedDeckContextProvider parsedDeckObj={parsedDeck}>
      <DeckChecklistView
        id={id}
        campaignId={campaignId}
        parsedDeck={parsedDeck}
        campaignDeck={deck}
        routeSlots={slots}
        investigator={investigator}
      />
    </ParsedDeckContextProvider>
  );
}

export default DeckChecklistViewWrapper;

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  assistantPanel: {
    paddingHorizontal: m,
    paddingVertical: s,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actionButtonsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: xs,
  },
  primaryButton: {
    paddingHorizontal: s,
    paddingVertical: xs,
    borderRadius: 6,
    marginRight: xs,
    marginBottom: xs,
  },
  secondaryButton: {
    paddingHorizontal: s,
    paddingVertical: xs,
    borderRadius: 6,
    borderWidth: 1,
    marginRight: xs,
    marginBottom: xs,
  },
  toggleGuideButton: {
    paddingVertical: xs,
  },
  toggleGuideRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sourceHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: m,
    paddingBottom: xs,
    paddingTop: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sourceHintText: {
    flex: 1,
    marginLeft: 6,
    marginRight: 4,
  },
  guideScroll: {
    maxHeight: 240,
    marginTop: xs,
  },
  guideSection: {
    paddingVertical: xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
