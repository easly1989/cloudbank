package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/ai"
	"github.com/easly1989/cloudbank/server/internal/assetvaluation"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/banksync"
	"github.com/easly1989/cloudbank/server/internal/bills"
	"github.com/easly1989/cloudbank/server/internal/budget"
	"github.com/easly1989/cloudbank/server/internal/category"
	"github.com/easly1989/cloudbank/server/internal/currency"
	"github.com/easly1989/cloudbank/server/internal/dashboard"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/insight"
	"github.com/easly1989/cloudbank/server/internal/integrity"
	"github.com/easly1989/cloudbank/server/internal/mailingest"
	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/payee"
	"github.com/easly1989/cloudbank/server/internal/pin"
	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/report"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/tag"
	"github.com/easly1989/cloudbank/server/internal/template"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/transfer"
	"github.com/easly1989/cloudbank/server/internal/vehicle"
	"github.com/easly1989/cloudbank/server/internal/wallet"
)

const walletCtxKey ctxKey = iota + 1

// walletHandlers serves the wallet CRUD endpoints. They are mounted inside the
// authenticated API group, so the current user is always in context.
type walletHandlers struct {
	// The app version, part of a wallet GET's ETag (#830).
	version       string
	svc           *wallet.Service
	currencies    *currency.Service
	accounts      *account.Service
	assetVals     *assetvaluation.Service
	categories    *category.Service
	payees        *payee.Service
	transactions  *transaction.Service
	tags          *tag.Service
	vehicles      *vehicle.Service
	goals         *goal.Service
	notifications *notify.Service
	transfers     *transfer.Service
	dashboard     *dashboard.Service
	pins          *pin.Service
	bills         *bills.Service
	ai            *ai.Service
	insights      *insight.Service
	bankSync      *banksync.Service
	mail          *mailingest.Service
	templates     *template.Service
	schedules     *schedule.Service
	assignments   *assignment.Service
	budgets       *budget.Service
	reports       *report.Service
	csv           *importio.Service
	rateProvider  currency.RateProvider
	integrity     *integrity.Service
	backup        *backup.Service
	kept          *backup.Kept
	attachments   *attachment.Service
	// demo, when set, applies the demo's limits and swaps the real bank
	// providers for the pretend bank.
	demo *demoHandlers
	// phone: no private calendar address (#1003).
	phone bool
}

type walletResponse struct {
	ID                 int64  `json:"id"`
	Title              string `json:"title"`
	OwnerName          string `json:"ownerName"`
	BaseCurrencyID     *int64 `json:"baseCurrencyId,omitempty"`
	Role               string `json:"role"`
	CreatedAt          string `json:"createdAt"`
	SchedulePostMonths int    `json:"schedulePostMonths"`
	BillsCategoryID    *int64 `json:"billsCategoryId,omitempty"`
}

func toWalletResponse(w wallet.Wallet) walletResponse {
	return walletResponse{
		ID: w.ID, Title: w.Title, OwnerName: w.OwnerName,
		BaseCurrencyID: w.BaseCurrencyID, Role: w.Role, CreatedAt: w.CreatedAt,
		SchedulePostMonths: w.SchedulePostMonths, BillsCategoryID: w.BillsCategoryID,
	}
}

func (h *walletHandlers) routes(r chi.Router) {
	r.Get("/wallets", h.list)
	if h.demo != nil {
		r.With(h.demo.newWallet).Post("/wallets", h.create)
	} else {
		r.Post("/wallets", h.create)
	}
	r.Route("/wallets/{walletId}", func(r chi.Router) {
		r.Use(h.walletContext)
		if h.demo != nil {
			r.Use(h.demo.fullWallet)
		}
		r.Get("/", h.get)
		r.Patch("/", h.update)
		r.Delete("/", h.delete)
		if h.currencies != nil {
			(&currencyHandlers{svc: h.currencies, provider: h.rateProvider}).walletRoutes(r)
		}
		if h.accounts != nil {
			(&accountHandlers{svc: h.accounts}).walletRoutes(r)
		}
		if h.assetVals != nil {
			(&assetValuationHandlers{svc: h.assetVals}).walletRoutes(r)
		}
		if h.categories != nil {
			(&categoryHandlers{svc: h.categories, rep: h.reports}).walletRoutes(r)
		}
		if h.payees != nil {
			(&payeeHandlers{svc: h.payees, rep: h.reports}).walletRoutes(r)
		}
		if h.transactions != nil {
			(&transactionHandlers{svc: h.transactions}).walletRoutes(r)
		}
		if h.tags != nil {
			(&tagHandlers{svc: h.tags, rep: h.reports}).walletRoutes(r)
		}
		if h.vehicles != nil {
			(&vehicleHandlers{svc: h.vehicles}).walletRoutes(r)
		}
		if h.goals != nil {
			(&goalHandlers{svc: h.goals}).walletRoutes(r)
		}
		if h.notifications != nil {
			(&notificationHandlers{svc: h.notifications}).walletRoutes(r)
		}
		if h.transfers != nil {
			(&transferHandlers{svc: h.transfers}).walletRoutes(r)
		}
		if h.dashboard != nil {
			(&dashboardHandlers{svc: h.dashboard, schedules: h.schedules}).walletRoutes(r)
		}
		if h.pins != nil {
			(&pinHandlers{svc: h.pins}).walletRoutes(r)
		}
		if h.bills != nil {
			(&billsHandlers{svc: h.bills}).walletRoutes(r)
		}
		if h.bills != nil && h.budgets != nil && h.transactions != nil && h.dashboard != nil {
			(&summaryHandlers{bills: h.bills, budgets: h.budgets, transactions: h.transactions, dashboard: h.dashboard}).walletRoutes(r)
		}
		if h.ai != nil {
			(&aiHandlers{svc: h.ai, insights: h.insights}).walletRoutes(r)
		}
		if h.bankSync != nil {
			(&bankSyncHandlers{svc: h.bankSync, demo: h.demo != nil}).walletRoutes(r)
		}
		if h.mail != nil && h.demo == nil {
			(&mailHandlers{svc: h.mail}).walletRoutes(r)
		}
		if h.templates != nil {
			(&templateHandlers{svc: h.templates}).walletRoutes(r)
		}
		if h.schedules != nil {
			(&scheduleHandlers{svc: h.schedules, noFeed: h.phone}).walletRoutes(r)
		}
		if h.assignments != nil {
			(&assignmentHandlers{svc: h.assignments}).walletRoutes(r)
		}
		if h.budgets != nil {
			(&budgetHandlers{svc: h.budgets}).walletRoutes(r)
		}
		if h.reports != nil {
			(&reportHandlers{svc: h.reports}).walletRoutes(r)
		}
		if h.csv != nil {
			(&importDataHandlers{svc: h.csv}).walletRoutes(r)
		}
		if h.integrity != nil {
			(&integrityHandlers{svc: h.integrity}).walletRoutes(r)
		}
		if h.backup != nil {
			(&backupHandlers{svc: h.backup}).walletRoutes(r)
		}
		if h.kept != nil {
			(&keptHandlers{svc: h.kept}).walletRoutes(r)
		}
		if h.attachments != nil {
			(&attachmentHandlers{svc: h.attachments}).walletRoutes(r)
		}
	})
}

func (h *walletHandlers) list(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	wallets, err := h.svc.List(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list wallets")
		return
	}
	out := make([]walletResponse, 0, len(wallets))
	for _, wl := range wallets {
		out = append(out, toWalletResponse(wl))
	}
	writeJSON(w, http.StatusOK, out)
}

type walletInput struct {
	Title              string `json:"title"`
	OwnerName          string `json:"ownerName"`
	BaseCurrency       string `json:"baseCurrency"`
	SchedulePostMonths int    `json:"schedulePostMonths"`
	BillsCategoryID    *int64 `json:"billsCategoryId"`
}

func (h *walletHandlers) create(w http.ResponseWriter, r *http.Request) {
	var in walletInput
	if !decodeJSON(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Title) == "" {
		writeError(w, http.StatusBadRequest, "invalid", "title is required")
		return
	}

	// Resolve the base currency (default EUR) up front so we never create a
	// wallet with an invalid currency code.
	baseCode := strings.TrimSpace(in.BaseCurrency)
	if baseCode == "" {
		baseCode = "EUR"
	}
	if h.currencies != nil {
		if _, ok := currency.Lookup(baseCode); !ok {
			writeError(w, http.StatusBadRequest, "unknown_code", "unknown base currency code")
			return
		}
	}

	user := userFromContext(r.Context())
	wl, err := h.svc.Create(r.Context(), user.ID, strings.TrimSpace(in.Title), strings.TrimSpace(in.OwnerName))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not create wallet")
		return
	}
	if h.currencies != nil {
		if _, err := h.currencies.AddCurrency(r.Context(), wl.ID, baseCode, true, user.Locale); err != nil {
			writeError(w, http.StatusInternalServerError, "internal", "could not set base currency")
			return
		}
	}
	writeJSON(w, http.StatusCreated, toWalletResponse(wl))
}

func (h *walletHandlers) get(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	writeJSON(w, http.StatusOK, toWalletResponse(wl))
}

func (h *walletHandlers) update(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	if wl.Role != wallet.RoleOwner {
		writeError(w, http.StatusForbidden, "forbidden", "only the wallet owner can change it")
		return
	}
	var in walletInput
	if !decodeJSON(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Title) == "" {
		writeError(w, http.StatusBadRequest, "invalid", "title is required")
		return
	}
	wl.Title = strings.TrimSpace(in.Title)
	wl.OwnerName = strings.TrimSpace(in.OwnerName)
	months := in.SchedulePostMonths
	if months < 0 {
		months = 0
	} else if months > wallet.MaxScheduleMonths {
		months = wallet.MaxScheduleMonths
	}
	wl.SchedulePostMonths = months
	wl.BillsCategoryID = in.BillsCategoryID
	if err := h.svc.Update(r.Context(), wl.ID, wl.Title, wl.OwnerName, months, in.BillsCategoryID); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not update wallet")
		return
	}
	writeJSON(w, http.StatusOK, toWalletResponse(wl))
}

func (h *walletHandlers) delete(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	if wl.Role != wallet.RoleOwner {
		writeError(w, http.StatusForbidden, "forbidden", "only the wallet owner can delete it")
		return
	}
	if err := h.svc.Delete(r.Context(), wl.ID); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not delete wallet")
		return
	}
	// The DB rows cascade; remove the wallet's attachment files too.
	if h.attachments != nil {
		_ = h.attachments.PurgeWallet(wl.ID)
	}
	w.WriteHeader(http.StatusNoContent)
}

// walletContext resolves {walletId}, verifies the current user is a member, and
// stashes the wallet (with the user's role) in the request context. Non-members
// get 404 so wallet existence is not leaked across users.
func (h *walletHandlers) walletContext(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(chi.URLParam(r, "walletId"), 10, 64)
		if err != nil || id <= 0 {
			writeError(w, http.StatusNotFound, "not_found", "wallet not found")
			return
		}
		user := userFromContext(r.Context())
		role, ok, err := h.svc.Membership(r.Context(), id, user.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", "could not check access")
			return
		}
		if !ok {
			writeError(w, http.StatusNotFound, "not_found", "wallet not found")
			return
		}
		wl, err := h.svc.Get(r.Context(), id)
		if errors.Is(err, wallet.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "wallet not found")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", "could not load wallet")
			return
		}
		wl.Role = role
		// Membership first: a non-member gets 404 whatever it sends.
		if h.conditionalGet(w, r, id, user.ID) {
			return
		}
		ctx := context.WithValue(r.Context(), walletCtxKey, wl)
		if v := r.Header.Get(reconciledLimitHeader); v != "" {
			most, err := strconv.Atoi(v)
			if err != nil || most < 0 {
				writeError(w, http.StatusBadRequest, "invalid", reconciledLimitHeader+" must be a whole number from 0 on")
				return
			}
			ctx = reconciled.WithLimit(ctx, id, most)
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func walletFromContext(ctx context.Context) (wallet.Wallet, bool) {
	wl, ok := ctx.Value(walletCtxKey).(wallet.Wallet)
	return wl, ok
}
