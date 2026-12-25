import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Flight, FlightFare, FlightLeg } from "@rakazo/contracts";
import { flightCheckedLabel, flightFareLabels, flightLegLabels } from "@rakazo/i18n/flight";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { dateLocaleForUi } from "../../lib/i18n/i18n";
import { useMobileTokens } from "../../lib/native/native";
import { FormModalSheet } from "../native/form-modal-sheet";
import { NativeActionButton } from "../native/native-action-button";
import { SheetCloseButton } from "../native/sheet-close-button";
import type { MessageActionProps } from "./message-bubble";

/** One outbound flight. Its sheet holds the flights, and for a round trip its returns. */
export function FlightCard({
  flight,
  width,
  actionProps,
  onPick,
}: {
  flight: Flight;
  width: number;
  actionProps: MessageActionProps;
  /** Drafts the picked trip; absent where the reader cannot write in the chat. */
  onPick?: (fare: FlightFare) => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(false);
  const leg = flightLegLabels(flight.outbound, dateLocaleForUi());
  const cheapest = flight.fares[0]!;
  const roundTrip = Boolean(cheapest.inbound);
  const ink = { color: tokens.foreground };
  const quiet = { color: tokens.mutedForeground };
  const surface = { backgroundColor: tokens.card, borderColor: tokens.border };
  const checked = flight.checkedAt && (
    <Text style={[styles.checked, quiet]}>
      {flightCheckedLabel(flight.checkedAt, dateLocaleForUi())}
    </Text>
  );
  const pick = (fare: FlightFare) => {
    setOpen(false);
    onPick?.(fare);
  };
  return (
    <View style={[styles.card, { width }, surface]}>
      <Pressable
        {...actionProps}
        testID="flight-card"
        accessibilityRole="button"
        onPress={() => {
          setSelected(false);
          setOpen(true);
        }}
        style={styles.body}
      >
        <Text style={[styles.title, ink]}>{leg.airlines}</Text>
        <Text style={[styles.detail, ink]}>{leg.times}</Text>
        <Facts of={[leg.route, leg.day]} color={tokens.mutedForeground} />
        <Facts of={[leg.stops, leg.duration, leg.cabins]} color={tokens.mutedForeground} />
        <View style={styles.fare}>
          <FareLines flight={flight} fare={cheapest} from />
          {checked}
        </View>
      </Pressable>
      <FormModalSheet
        visible={open}
        title={leg.route}
        onClose={() => setOpen(false)}
        leading={null}
        trailing={<SheetCloseButton onPress={() => setOpen(false)} />}
      >
        <LegDetails leg={flight.outbound} />
        <View>
          <FareLines flight={flight} fare={cheapest} from bags={!roundTrip} />
          {checked}
        </View>
        {onPick && !selected && (
          <NativeActionButton
            label={t`Select flight`}
            onPress={() => (roundTrip ? setSelected(true) : pick(cheapest))}
          />
        )}
        {roundTrip && (selected || !onPick) && (
          <>
            <Text accessibilityRole="header" style={[styles.title, ink]}>
              {t`Return flights`}
            </Text>
            {flight.fares.map((fare, index) => (
              <View key={index} style={[styles.card, styles.body, surface]}>
                <LegDetails leg={fare.inbound!} />
                <View style={styles.fare}>
                  <FareLines flight={flight} fare={fare} bags />
                </View>
                {onPick && (
                  <NativeActionButton
                    label={t`Select return`}
                    accessibilityLabel={t`Select return ${ph({ times: flightLegLabels(fare.inbound!, dateLocaleForUi()).times })}`}
                    prominence="secondary"
                    fill
                    onPress={() => pick(fare)}
                  />
                )}
              </View>
            ))}
          </>
        )}
      </FormModalSheet>
    </View>
  );
}

function FareLines({
  flight,
  fare,
  from = false,
  bags = false,
}: {
  flight: Flight;
  fare: FlightFare;
  /** The cheapest of several returns, not the only total. */
  from?: boolean;
  bags?: boolean;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { price, covers, bags: counts } = flightFareLabels(fare, flight, dateLocaleForUi());
  const quiet = [styles.detail, { color: tokens.mutedForeground }];
  return (
    <>
      <Text style={[styles.title, { color: tokens.foreground }]}>
        {from && fare.price && flight.fares.length > 1 ? t`From ${ph({ price })}` : price}
      </Text>
      <Text style={quiet}>{covers}</Text>
      {bags && <Facts of={counts} color={tokens.mutedForeground} />}
    </>
  );
}

/** Known facts side by side, leaving out the ones the source did not name. */
function Facts({ of, color }: { of: readonly (string | number | undefined)[]; color: string }) {
  return (
    <View style={styles.facts}>
      {of.map((fact) =>
        fact ? (
          <Text key={fact} style={[styles.detail, { color }]}>
            {fact}
          </Text>
        ) : null,
      )}
    </View>
  );
}

function LegDetails({ leg }: { leg: FlightLeg }) {
  const tokens = useMobileTokens();
  const labels = flightLegLabels(leg, dateLocaleForUi());
  const ink = { color: tokens.foreground };
  const quiet = [styles.detail, { color: tokens.mutedForeground }];
  return (
    <View style={styles.leg}>
      <Facts of={[labels.stops, labels.duration]} color={tokens.mutedForeground} />
      {labels.flights.map((flight, index) => (
        <View key={index}>
          <Text style={[styles.title, ink]}>{flight.name}</Text>
          <Facts of={[flight.day, flight.times]} color={tokens.foreground} />
          <Facts of={[flight.route, flight.cabin]} color={tokens.mutedForeground} />
          {flight.operatedBy && <Text style={quiet}>{flight.operatedBy}</Text>}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  body: { flexGrow: 1, gap: 4, padding: 16 },
  title: { ...typeScale.cardTitle, fontWeight: fontWeight.semibold },
  detail: typeScale.secondary,
  checked: typeScale.caption,
  fare: { marginTop: "auto", paddingTop: 12 },
  leg: { gap: 12 },
  facts: { flexDirection: "row", flexWrap: "wrap", columnGap: 12 },
});
