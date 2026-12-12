import {
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  PasswordInput,
  Stack,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import { useDisclosure, useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { IconKey, IconPlus, IconUser } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import {
  createUser,
  deleteUserPasskeys,
  listUsers,
  resetUserPassword,
  setUserDisabled,
  type User,
} from "../../api/client";
import { useAuth, useAuthConfig } from "../../auth/AuthProvider";
import { useConfirm } from "../../components/confirmContext";
import { usePhoneBar } from "../../components/phoneBarSpec";
import { notifyError } from "../../notifyError";
import { SettingRow } from "../settings/SettingRow";

export function UsersPage() {
  const { t } = useTranslation();
  const { user: current } = useAuth();
  // Signing in through SSO only (#620): no passwords to set or reset.
  const config = useAuthConfig().data;
  const ssoOnly = config?.passwordLogin === false;
  const passkeys = !!config?.passkeys;
  const confirm = useConfirm();
  const qc = useQueryClient();
  const usersQuery = useQuery({ queryKey: ["admin", "users"], queryFn: listUsers });
  const invalidate = () => qc.invalidateQueries({ queryKey: ["admin", "users"] });

  const disableMutation = useMutation({
    mutationFn: ({ id, disabled }: { id: number; disabled: boolean }) =>
      setUserDisabled(id, disabled),
    onSuccess: invalidate,
    onError: notifyError,
  });

  const passkeysMutation = useMutation({
    mutationFn: deleteUserPasskeys,
    onSuccess: invalidate,
    onError: notifyError,
  });
  // A user who lost their device (#798): after this they sign in with the
  // password or a recovery code, and can add passkeys again.
  const askRemovePasskeys = async (u: User) => {
    const ok = await confirm({
      title: t("admin.removePasskeysTitle", { username: u.username }),
      body: t("admin.removePasskeysBody", { username: u.username, count: u.passkeyCount ?? 0 }),
      confirmLabel: t("admin.removePasskeys"),
      danger: true,
    });
    if (ok) passkeysMutation.mutate(u.id);
  };

  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  const [createOpened, createHandlers] = useDisclosure(false);
  const [resetTarget, setResetTarget] = useState<User | null>(null);
  // On a phone Add user is the bar's middle button (#926), and Administration's
  // own leads here with it pressed.
  usePhoneBar({
    main: {
      label: t("admin.create"),
      short: t("admin.createShort"),
      icon: IconPlus,
      onClick: createHandlers.open,
    },
  });
  const location = useLocation();
  const navigate = useNavigate();
  const asked = !!(location.state as { create?: boolean } | null)?.create;
  const { open } = createHandlers;
  useEffect(() => {
    if (!asked) return;
    navigate(location.pathname, { replace: true, state: null });
    open();
  }, [asked, open, navigate, location.pathname]);

  const actions = (u: User) => (
    <Group gap="xs">
      {!ssoOnly && (
        <Button size="xs" variant="default" onClick={() => setResetTarget(u)}>
          {t("admin.resetPassword")}
        </Button>
      )}
      {passkeys && !!u.passkeyCount && current?.id !== u.id && (
        <Button
          size="xs"
          variant="default"
          leftSection={<IconKey size={14} />}
          onClick={() => void askRemovePasskeys(u)}
        >
          {t("admin.removePasskeys")}
        </Button>
      )}
      {current?.id !== u.id && (
        <Button
          size="xs"
          variant="light"
          color={u.disabled ? "green" : "red"}
          onClick={() => disableMutation.mutate({ id: u.id, disabled: !u.disabled })}
        >
          {u.disabled ? t("admin.enable") : t("admin.disable")}
        </Button>
      )}
    </Group>
  );
  const you = (u: User) =>
    current?.id === u.id && (
      <Badge ml="xs" size="xs" variant="light">
        {t("admin.you")}
      </Badge>
    );

  return (
    <Stack>
      {/* Settings › Administration › People names the page (#800). */}
      <Group justify="flex-end" visibleFrom="sm">
        <Button onClick={createHandlers.open}>{t("admin.create")}</Button>
      </Group>

      {phone ? (
        // A phone (#926): one card per person, the table's columns as a line
        // under the name and its buttons under that.
        <Stack gap={4}>
          {usersQuery.data?.map((u) => (
            <SettingRow
              key={u.id}
              icon={IconUser}
              title={
                <>
                  {u.username}
                  {you(u)}
                </>
              }
              description={[
                u.email,
                u.isAdmin && t("admin.admin"),
                u.disabled ? t("admin.disabled") : t("admin.active"),
                passkeys &&
                  (u.passkeyCount
                    ? t("passkeys.count", { count: u.passkeyCount })
                    : t("passkeys.none")),
              ]
                .filter(Boolean)
                .join(" · ")}
              control={actions(u)}
            />
          ))}
        </Stack>
      ) : (
        <Table.ScrollContainer minWidth={passkeys ? 820 : 680}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("admin.username")}</Table.Th>
                <Table.Th>{t("admin.email")}</Table.Th>
                <Table.Th>{t("admin.role")}</Table.Th>
                <Table.Th>{t("admin.status")}</Table.Th>
                {passkeys && <Table.Th>{t("admin.passkeys")}</Table.Th>}
                <Table.Th>{t("admin.actions")}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {usersQuery.data?.map((u) => (
                <Table.Tr key={u.id}>
                  <Table.Td>
                    {u.username}
                    {you(u)}
                  </Table.Td>
                  <Table.Td>{u.email}</Table.Td>
                  <Table.Td>
                    {u.isAdmin ? <Badge color="teal">{t("admin.admin")}</Badge> : "—"}
                  </Table.Td>
                  <Table.Td>
                    {u.disabled ? (
                      <Badge color="red">{t("admin.disabled")}</Badge>
                    ) : (
                      <Badge color="green">{t("admin.active")}</Badge>
                    )}
                  </Table.Td>
                  {passkeys && (
                    <Table.Td>
                      {u.passkeyCount ? (
                        t("passkeys.count", { count: u.passkeyCount })
                      ) : (
                        <Text span size="sm" c="dimmed">
                          {t("passkeys.none")}
                        </Text>
                      )}
                    </Table.Td>
                  )}
                  <Table.Td>{actions(u)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {passkeys && (
        <Text size="xs" c="dimmed">
          {t("admin.ownPasskeys")}
        </Text>
      )}

      <CreateUserModal
        ssoOnly={ssoOnly}
        opened={createOpened}
        onClose={createHandlers.close}
        onCreated={invalidate}
      />
      <ResetPasswordModal user={resetTarget} onClose={() => setResetTarget(null)} />
    </Stack>
  );
}

function CreateUserModal({
  ssoOnly,
  opened,
  onClose,
  onCreated,
}: {
  ssoOnly: boolean;
  opened: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const provider = useAuthConfig().data?.oidc.name ?? "SSO";
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const ready = ssoOnly ? !!username && email.includes("@") : !!username && password.length >= 8;

  const mutation = useMutation({
    mutationFn: () =>
      createUser(ssoOnly ? { username, email, isAdmin } : { username, email, password, isAdmin }),
    onSuccess: () => {
      notifications.show({ color: "green", message: t("admin.userCreated") });
      setUsername("");
      setEmail("");
      setPassword("");
      setIsAdmin(false);
      onCreated();
      onClose();
    },
    onError: (err: unknown) => notifyError(err),
  });

  return (
    <Modal opened={opened} onClose={onClose} title={t("admin.createTitle")}>
      <Stack>
        <TextInput
          label={t("admin.username")}
          required
          value={username}
          onChange={(e) => setUsername(e.currentTarget.value)}
        />
        <TextInput
          label={t("admin.email")}
          type="email"
          required={ssoOnly}
          description={ssoOnly ? t("admin.emailSso", { provider }) : undefined}
          value={email}
          onChange={(e) => setEmail(e.currentTarget.value)}
        />
        {!ssoOnly && (
          <PasswordInput
            label={t("admin.password")}
            required
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
          />
        )}
        <Checkbox
          label={t("admin.makeAdmin")}
          checked={isAdmin}
          onChange={(e) => setIsAdmin(e.currentTarget.checked)}
        />
        <Button onClick={() => mutation.mutate()} loading={mutation.isPending} disabled={!ready}>
          {t("admin.create")}
        </Button>
      </Stack>
    </Modal>
  );
}

function ResetPasswordModal({ user, onClose }: { user: User | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");

  const mutation = useMutation({
    mutationFn: () => resetUserPassword(user!.id, password),
    onSuccess: () => {
      notifications.show({ color: "green", message: t("admin.passwordReset") });
      setPassword("");
      onClose();
    },
    onError: (err: unknown) => notifyError(err),
  });

  return (
    <Modal
      opened={user !== null}
      onClose={onClose}
      title={user ? `${t("admin.resetPassword")} — ${user.username}` : ""}
    >
      <Stack>
        <PasswordInput
          label={t("admin.newPassword")}
          required
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
        />
        <Button
          onClick={() => mutation.mutate()}
          loading={mutation.isPending}
          disabled={password.length < 8}
        >
          {t("admin.resetPassword")}
        </Button>
      </Stack>
    </Modal>
  );
}
