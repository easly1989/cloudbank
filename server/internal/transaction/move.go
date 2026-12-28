package transaction

import (
	"context"
	"database/sql"
	"errors"

	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Moving a transaction to another account, for one entered or imported on the
// wrong one. Its account changes and nothing else does. A reconciled one was
// checked against its account's statement, so it does not move until it is taken
// out of reconciled, which can put another of the same amount in its place.

// Sentinel errors of a move.
var (
	ErrMoveReconciled  = errors.New("transaction: a reconciled transaction cannot be moved")
	ErrMoveSameAccount = errors.New("transaction: the transaction is on that account already")
	ErrMoveClosed      = errors.New("transaction: the account is closed")
	ErrMoveCurrency    = errors.New("transaction: the account has another currency")
	// ErrMoveOtherSide means the transfer's other side is on that account.
	ErrMoveOtherSide = errors.New("transaction: both sides of a transfer would be on one account")
	// ErrReplacement means one of the two rows does not fit: they must be on one
	// account, for the same amount, the first reconciled and the other not.
	ErrReplacement = errors.New("transaction: the transaction cannot be reconciled in place of the other")
)

// MoveToAccount puts a transaction on another open account of the same wallet
// and currency. Of a transfer, only this side moves, and the two stay linked.
// The account a bank row leaves still counts its import ref as imported.
func (s *Service) MoveToAccount(ctx context.Context, walletID, id, accountID int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	row, err := inThisWallet(ctx, qtx, walletID, id)
	if err != nil {
		return err
	}
	if err := checkMove(ctx, qtx, row, accountID); err != nil {
		return err
	}
	if err := qtx.MoveTransaction(ctx, db.MoveTransactionParams{AccountID: accountID, ID: id}); err != nil {
		return err
	}
	if row.ImportRef != "" {
		if err := keepRef(ctx, qtx, row, accountID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func inThisWallet(ctx context.Context, qtx *db.Queries, walletID, id int64) (db.Transaction, error) {
	row, err := qtx.GetTransaction(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && row.WalletID != walletID) {
		return db.Transaction{}, ErrNotFound
	}
	return row, err
}

// checkMove says why a row cannot go to an account.
func checkMove(ctx context.Context, qtx *db.Queries, row db.Transaction, accountID int64) error {
	to, err := qtx.GetAccount(ctx, accountID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && to.WalletID != row.WalletID) {
		return ErrInvalidAccount
	}
	if err != nil {
		return err
	}
	from, err := qtx.GetAccount(ctx, row.AccountID)
	if err != nil {
		return err
	}
	switch {
	case row.Status == StatusReconciled:
		return ErrMoveReconciled
	case to.ID == from.ID:
		return ErrMoveSameAccount
	case to.Closed != 0:
		return ErrMoveClosed
	case to.CurrencyID != from.CurrencyID:
		return ErrMoveCurrency
	}
	tr, err := qtx.GetTransferByTransaction(ctx, db.GetTransferByTransactionParams{TxnFromID: row.ID, TxnToID: row.ID})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	otherID := tr.TxnToID
	if otherID == row.ID {
		otherID = tr.TxnFromID
	}
	other, err := qtx.GetTransaction(ctx, otherID)
	if err != nil {
		return err
	}
	if other.AccountID == accountID {
		return ErrMoveOtherSide
	}
	return nil
}

// keepRef records a moved row's import ref for the account it came from, so
// that the bank does not bring it back there. Only the first account it leaves
// is where its bank sends it, and once it is back there it has the ref itself.
func keepRef(ctx context.Context, qtx *db.Queries, was db.Transaction, accountID int64) error {
	id := sql.NullInt64{Int64: was.ID, Valid: true}
	brought, err := qtx.ImportRefIsFromElsewhere(ctx, db.ImportRefIsFromElsewhereParams{
		TransactionID: id, ImportRef: was.ImportRef, AccountID: was.AccountID,
	})
	if err != nil {
		return err
	}
	if !brought {
		if _, err := qtx.RecordMovedImportRef(ctx, db.RecordMovedImportRefParams{
			AccountID: was.AccountID, ImportRef: was.ImportRef, TransactionID: was.ID,
		}); err != nil {
			return err
		}
	}
	return qtx.DeleteMovedImportRef(ctx, db.DeleteMovedImportRefParams{
		AccountID: accountID, ImportRef: was.ImportRef, TransactionID: id,
	})
}

// ReplaceReconciled gives a reconciled transaction another status and marks
// replacementID reconciled in its place, both or neither: the account's
// reconciled balance stays what its statement said.
func (s *Service) ReplaceReconciled(ctx context.Context, walletID, id int64, status int, replacementID int64) error {
	if status < 0 || status >= statusCount {
		return ErrInvalidStatus
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	row, err := inThisWallet(ctx, qtx, walletID, id)
	if err != nil {
		return err
	}
	other, err := inThisWallet(ctx, qtx, walletID, replacementID)
	if errors.Is(err, ErrNotFound) {
		return ErrReplacement
	}
	if err != nil {
		return err
	}
	if row.Status != StatusReconciled || status == StatusReconciled || other.Status == StatusReconciled ||
		other.AccountID != row.AccountID || other.Amount != row.Amount {
		return ErrReplacement
	}
	if err := reconciled.Check(ctx, tx, []int64{id}, false); err != nil {
		return err
	}
	for _, p := range []db.UpdateTransactionStatusParams{
		{Status: int64(status), ID: id}, {Status: StatusReconciled, ID: replacementID},
	} {
		if err := qtx.UpdateTransactionStatus(ctx, p); err != nil {
			return err
		}
	}
	return tx.Commit()
}
