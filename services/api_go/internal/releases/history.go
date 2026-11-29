package releases

import (
	"context"
	"database/sql"
	"encoding/json"
)

const (
	DefaultHistoryPageSize = 20
	MaxHistoryPageSize     = 100
)

type HistoryItem struct {
	ID      int64   `json:"id"`
	Release Release `json:"release"`
}

type HistoryPage struct {
	Items    []HistoryItem `json:"items"`
	Total    int64         `json:"total"`
	Page     int           `json:"page"`
	PageSize int           `json:"pageSize"`
}

func archivePublication(ctx context.Context, tx *sql.Tx, release Release, publishedAt int64) error {
	payload, err := json.Marshal(release)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO android_release_history(published_at,metadata) VALUES(?,?)", publishedAt, string(payload))
	return err
}

func (s *Service) DeleteHistory(ctx context.Context, id int64) error {
	if id < 1 {
		return ErrInput
	}
	// A publication snapshot does not own its APK: the same package can be
	// referenced by the current release, a draft, or another publication.
	result, err := s.db.ExecContext(ctx, "DELETE FROM android_release_history WHERE id=?", id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) History(ctx context.Context, page, pageSize int) (HistoryPage, error) {
	if page < 1 || pageSize < 1 || pageSize > MaxHistoryPageSize || int64(page-1) > (1<<63-1)/int64(pageSize) {
		return HistoryPage{}, ErrInput
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return HistoryPage{}, err
	}
	defer tx.Rollback()
	result := HistoryPage{Items: make([]HistoryItem, 0, pageSize), Page: page, PageSize: pageSize}
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM android_release_history").Scan(&result.Total); err != nil {
		return HistoryPage{}, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT id,metadata FROM android_release_history ORDER BY published_at DESC,id DESC LIMIT ? OFFSET ?", pageSize, int64(page-1)*int64(pageSize))
	if err != nil {
		return HistoryPage{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var item HistoryItem
		var payload string
		if err := rows.Scan(&item.ID, &payload); err != nil {
			return HistoryPage{}, err
		}
		if err := json.Unmarshal([]byte(payload), &item.Release); err != nil {
			return HistoryPage{}, err
		}
		result.Items = append(result.Items, item)
	}
	if err := rows.Err(); err != nil {
		return HistoryPage{}, err
	}
	if err := rows.Close(); err != nil {
		return HistoryPage{}, err
	}
	if err := tx.Commit(); err != nil {
		return HistoryPage{}, err
	}
	return result, nil
}
