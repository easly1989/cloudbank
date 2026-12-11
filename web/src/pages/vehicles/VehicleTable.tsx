import { ActionIcon, Button, Menu, UnstyledButton } from "@mantine/core";
import { IconChartLine, IconDots, IconPencil, IconTrash } from "@tabler/icons-react";

import { amountColor } from "../../amountTone";
import { useState, type MouseEvent } from "react";
import { Trans, useTranslation } from "react-i18next";

import { daysBetween, lastFill, type VehicleLine } from "./vehicleList";
import classes from "./vehicles.module.css";
import { code, useFigures, type VehicleActions, type VehicleFormat } from "./vehicleWords";
import { useDateFormat } from "../../dates";

interface ListProps {
  lines: VehicleLine[];
  format: VehicleFormat;
  actions: VehicleActions;
}

const stop = (fn: () => void) => (e: MouseEvent) => {
  e.stopPropagation();
  fn();
};

/** The ⋯ menu's items, shared by the button and the right-click menu. */
function VehicleMenuItems({ l, actions }: { l: VehicleLine; actions: VehicleActions }) {
  const { t } = useTranslation();
  return (
    <>
      <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => actions.onOpen(l)}>
        {t("vehicles.menu.edit")}
      </Menu.Item>
      <Menu.Item
        leftSection={<IconChartLine size={16} />}
        disabled={l.linked === 0}
        onClick={() => actions.onReport(l)}
      >
        {t("vehicles.menu.report")}
      </Menu.Item>
      <Menu.Divider />
      <Menu.Item
        color="red"
        leftSection={<IconTrash size={16} />}
        onClick={() => actions.onDelete(l)}
      >
        {t("vehicles.menu.delete")}
      </Menu.Item>
    </>
  );
}

function VehicleMenu({
  l,
  actions,
  size = 30,
}: {
  l: VehicleLine;
  actions: VehicleActions;
  size?: number;
}) {
  const { t } = useTranslation();
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={size}
          aria-label={t("vehicles.actionsFor", { name: l.vehicle.name })}
          onClick={(e) => e.stopPropagation()}
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <VehicleMenuItems l={l} actions={actions} />
      </Menu.Dropdown>
    </Menu>
  );
}

function Plate({ plate }: { plate: string }) {
  return plate ? <span className={classes.plate}>{plate}</span> : null;
}

/**
 * A row per vehicle in the register's card (#574): what its fuel cost over the
 * last twelve months, the kilometres, the cost of one, the litres per 100 km
 * and the last fill. Report opens the Reports page on it; so do ⋯ and a right
 * click, which keep it when the page is too narrow for the button.
 */
export function VehicleTable({ lines, format, actions }: ListProps) {
  const { t } = useTranslation();
  const cellDate = useDateFormat();
  const fig = useFigures(format);
  const [menu, setMenu] = useState<{ x: number; y: number; l: VehicleLine } | null>(null);
  const ago = (date: string) => {
    const n = daysBetween(date, format.today);
    return n <= 0 ? t("vehicles.today") : t("vehicles.daysAgo", { count: n });
  };

  return (
    <div className={classes.card} data-testid="vehicles-table" data-tour="vehicles-table">
      <div className={`${classes.tr} ${classes.head}`} role="presentation">
        <span>{t("vehicles.col.vehicle")}</span>
        <span className={classes.r}>{t("vehicles.col.fuel")}</span>
        <span className={classes.r}>{t("vehicles.col.distance")}</span>
        <span className={classes.r}>{t("vehicles.col.perKm")}</span>
        <span className={classes.r} data-tour="vehicles-memo">
          {t("vehicles.col.per100")}
        </span>
        <span className={classes.last}>{t("vehicles.col.lastFill")}</span>
        <span className={classes.report} />
        <span />
      </div>
      {lines.map((l) => {
        const last = lastFill(l);
        return (
          <div
            key={l.vehicle.id}
            className={classes.tr}
            data-row
            data-testid={`vehicle-row-${l.vehicle.id}`}
            onClick={() => actions.onOpen(l)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, l });
            }}
          >
            <span className={classes.name}>
              <span className={classes.nameTop}>
                <UnstyledButton
                  className={classes.nameText}
                  data-truncate-ok
                  onClick={stop(() => actions.onOpen(l))}
                >
                  {l.vehicle.name}
                </UnstyledButton>
                <Plate plate={l.vehicle.plate} />
              </span>
              {l.vehicle.notes && <span className={classes.sub}>{l.vehicle.notes}</span>}
            </span>
            {l.fills > 0 ? (
              <>
                <span className={`${classes.r} ${classes.two}`}>
                  <span className={classes.mono}>{format.money(l.cost)}</span>
                  <span className={classes.sub}>{t("vehicles.fills", { count: l.fills })}</span>
                </span>
                <span className={`${classes.r} ${classes.mono}`}>{fig.distance(l)}</span>
                <span className={`${classes.r} ${classes.mono}`}>{fig.perKm(l)}</span>
                <span className={`${classes.r} ${classes.mono}`}>{fig.per100(l)}</span>
              </>
            ) : (
              <span className={classes.none} data-wide={!last || undefined}>
                {l.linked > 0
                  ? t("vehicles.noneLately")
                  : t("vehicles.noFills", { name: l.vehicle.name })}
              </span>
            )}
            {/* Without a fill the message above takes this cell too. */}
            {last && (
              <span className={`${classes.two} ${classes.last}`}>
                <span>
                  {cellDate(last.date)}
                  <span className={classes.dim}> · {ago(last.date)}</span>
                </span>
                {last.meter > 0 && (
                  <span className={classes.sub}>
                    {t("vehicles.onTheClock", {
                      distance: `${format.num(last.meter, 0)} ${t("reports.unitDistance")}`,
                    })}
                  </span>
                )}
              </span>
            )}
            <span className={classes.report}>
              {l.linked > 0 && (
                <Button
                  variant="default"
                  size="compact-sm"
                  className={classes.rowButton}
                  leftSection={<IconChartLine size={14} />}
                  aria-label={t("vehicles.reportFor", { name: l.vehicle.name })}
                  onClick={stop(() => actions.onReport(l))}
                >
                  {t("vehicles.report")}
                </Button>
              )}
            </span>
            <span>
              <VehicleMenu l={l} actions={actions} />
            </span>
          </div>
        );
      })}

      {/* The right-click menu, at the pointer. */}
      <Menu
        opened={menu != null}
        onClose={() => setMenu(null)}
        position="bottom-start"
        withinPortal
        shadow="md"
      >
        <Menu.Target>
          <div
            aria-hidden
            style={{
              position: "fixed",
              left: menu?.x ?? 0,
              top: menu?.y ?? 0,
              width: 0,
              height: 0,
            }}
          />
        </Menu.Target>
        <Menu.Dropdown>{menu && <VehicleMenuItems l={menu.l} actions={actions} />}</Menu.Dropdown>
      </Menu>
    </div>
  );
}

/**
 * The line under the list: the period. The vehicles tour explains the memo,
 * pointing at the Consumption column, or at this line on the phone.
 */
export function VehiclesLine({ tour = false }: { tour?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className={classes.line} data-tour={tour ? "vehicles-memo" : undefined}>
      {t("vehicles.line")}
    </span>
  );
}

/**
 * The phone (#924, Vehicles of #824): a card per vehicle, its four figures in
 * a 2 × 2 grid (fuel, distance, a km, consumption), then the last fill and
 * Report. The table's columns become the grid, so nothing scrolls sideways.
 */
export function VehiclePhoneList({ lines, format, actions }: ListProps) {
  const { t } = useTranslation();
  const cellDate = useDateFormat();
  const fig = useFigures(format);
  const ago = (date: string) => {
    const n = daysBetween(date, format.today);
    return n <= 0 ? t("vehicles.today") : t("vehicles.daysAgo", { count: n });
  };
  return (
    <div className={classes.pcards} data-testid="vehicles-table" data-tour="vehicles-table">
      {lines.map((l) => {
        const last = lastFill(l);
        const cell = (label: string, value: string, sub?: string, color?: string) => (
          <span className={classes.pfig}>
            <span className={classes.pfigLabel}>{label}</span>
            <span className={classes.pfigValue} style={{ color }} data-cb-sensitive>
              {value}
            </span>
            {sub && <span className={classes.pfigLabel}>{sub}</span>}
          </span>
        );
        return (
          // The card opens its vehicle wherever it is tapped; its name is the
          // button, as ⋮ and Report are buttons of their own.
          <div
            key={l.vehicle.id}
            className={classes.pcard}
            data-testid={`vehicle-row-${l.vehicle.id}`}
            onClick={() => actions.onOpen(l)}
          >
            <div className={classes.pcardHead}>
              <UnstyledButton className={classes.pcardName} onClick={stop(() => actions.onOpen(l))}>
                <span className={classes.nameTop}>
                  <span className={classes.nameText} data-truncate-ok>
                    {l.vehicle.name}
                  </span>
                  <Plate plate={l.vehicle.plate} />
                </span>
                {l.vehicle.notes && (
                  <span className={classes.sub} data-truncate-ok>
                    {l.vehicle.notes}
                  </span>
                )}
              </UnstyledButton>
              <VehicleMenu l={l} actions={actions} size={44} />
            </div>
            {l.fills > 0 ? (
              <div className={classes.pgrid}>
                {cell(
                  t("vehicles.col.fuel"),
                  format.money(l.cost),
                  t("vehicles.fills", { count: l.fills }),
                  amountColor(-l.cost),
                )}
                {cell(t("vehicles.col.distance"), fig.distance(l))}
                {cell(t("vehicles.col.perKm"), fig.perKm(l))}
                {cell(t("vehicles.col.per100"), fig.per100(l))}
              </div>
            ) : (
              <p className={classes.pnone}>
                {l.linked > 0
                  ? t("vehicles.noneLately")
                  : t("vehicles.noFills", { name: l.vehicle.name })}
              </p>
            )}
            {(last || l.linked > 0) && (
              <div className={classes.pfoot}>
                <span>
                  {last && (
                    <>
                      {t("vehicles.col.lastFill")} {cellDate(last.date)}, {ago(last.date)}
                      {last.meter > 0 &&
                        ` · ${t("vehicles.onTheClock", {
                          distance: `${format.num(last.meter, 0)} ${t("reports.unitDistance")}`,
                        })}`}
                    </>
                  )}
                </span>
                {l.linked > 0 && (
                  <UnstyledButton
                    className={classes.plink}
                    aria-label={t("vehicles.reportFor", { name: l.vehicle.name })}
                    onClick={stop(() => actions.onReport(l))}
                  >
                    {t("vehicles.report")}
                  </UnstyledButton>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Empty is an invitation: what the page works out, and the three steps that
 * get a vehicle's fuel onto it — the memo's tokens being the one nobody
 * guesses.
 */
export function VehiclesEmpty({ onAdd }: { onAdd: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={classes.empty} data-testid="vehicles-empty">
      <h3 className={classes.emptyTitle}>{t("vehicles.empty.title")}</h3>
      <p className={classes.emptyBody}>{t("vehicles.empty.body")}</p>
      <ol className={classes.steps}>
        {[1, 2, 3].map((n) => (
          <li key={n} className={classes.step}>
            <span className={classes.stepNumber}>{n}</span>
            <span>
              {t(`vehicles.empty.step${n}`)}
              <span className={classes.stepSub}>
                <Trans i18nKey={`vehicles.empty.step${n}Sub`} components={{ code }} />
              </span>
            </span>
          </li>
        ))}
      </ol>
      <Button onClick={onAdd} data-tour="vehicles-add">
        {t("vehicles.add")}
      </Button>
    </div>
  );
}
