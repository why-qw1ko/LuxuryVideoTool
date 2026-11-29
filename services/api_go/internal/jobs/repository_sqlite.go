package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/resolver"
)

type SQLiteRepository struct{ db *sql.DB }
type scanner interface{ Scan(...any) error }

func NewSQLiteRepository(db *sql.DB) *SQLiteRepository { return &SQLiteRepository{db: db} }

func (r *SQLiteRepository) FindByIdempotencyKey(ctx context.Context, userID, key string) (Job, error) {
	return r.find(ctx, `j.user_id = ? AND j.idempotency_key = ?`, userID, key)
}
func (r *SQLiteRepository) FindByID(ctx context.Context, userID, jobID string) (Job, error) {
	job, err := r.find(ctx, `j.user_id = ? AND j.id = ?`, userID, jobID)
	if err != nil {
		return Job{}, err
	}
	if job.Status == "completed" {
		items, filesErr := r.FindFiles(ctx, userID, jobID)
		if filesErr != nil {
			return Job{}, filesErr
		}
		if job.Result == nil {
			job.Result = map[string]any{}
		}
		if value, ok := job.Result.(map[string]any); ok {
			value["files"] = items
		}
	}
	return job, nil
}

func (r *SQLiteRepository) FindAnyByID(ctx context.Context, jobID string) (Job, error) {
	job, err := r.findOwner(ctx, `j.id = ?`, jobID)
	if err != nil {
		return Job{}, err
	}
	if job.Status == "completed" {
		items, filesErr := r.FindFiles(ctx, job.UserID, jobID)
		if filesErr != nil {
			return Job{}, filesErr
		}
		if job.Result == nil {
			job.Result = map[string]any{}
		}
		if value, ok := job.Result.(map[string]any); ok {
			value["files"] = items
		}
	}
	return job, nil
}

func (r *SQLiteRepository) ListDeletedJobOwners(ctx context.Context) ([]DeletedJobOwner, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT u.id, u.username_normalized, u.display_name
		FROM users u
		WHERE u.deleted_at IS NOT NULL AND EXISTS (SELECT 1 FROM jobs j WHERE j.user_id = u.id)
		ORDER BY u.username_normalized ASC`)
	if err != nil {
		return nil, fmt.Errorf("list deleted job owners: %w", err)
	}
	defer rows.Close()

	owners := make([]DeletedJobOwner, 0)
	for rows.Next() {
		var owner DeletedJobOwner
		if err := rows.Scan(&owner.ID, &owner.Username, &owner.DisplayName); err != nil {
			return nil, fmt.Errorf("scan deleted job owner: %w", err)
		}
		owners = append(owners, owner)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list deleted job owners: %w", err)
	}
	return owners, nil
}

const jobListFrom = ` FROM jobs j LEFT JOIN works w ON w.id = j.work_id`

func jobListFilter(input ListInput, withOwner bool) (string, []any) {
	where := []string{"1=1"}
	var args []any
	if !withOwner || input.UserID != "" {
		where = append(where, "j.user_id = ?")
		args = append(args, input.UserID)
	}
	if input.Status != "" {
		// "processing" 是前端合并后的筛选组：命中所有瞬态处理阶段。
		if input.Status == "processing" {
			where = append(where, "j.status IN ('resolving','downloading','extracting','transcribing','postprocessing')")
		} else {
			where = append(where, "j.status = ?")
			args = append(args, input.Status)
		}
	}
	if input.Action != "" {
		where = append(where, "j.action = ?")
		args = append(args, input.Action)
	}
	if input.Query != "" {
		searchClause := "j.input_text LIKE ? ESCAPE '\\' OR w.title LIKE ? ESCAPE '\\' OR w.author_name LIKE ? ESCAPE '\\'"
		like := "%" + escapeLike(input.Query) + "%"
		args = append(args, like, like, like)
		if withOwner {
			searchClause += " OR j.id LIKE ? ESCAPE '\\'"
			args = append(args, like)
		}
		where = append(where, "("+searchClause+")")
	}
	return strings.Join(where, " AND "), args
}

func countJobs(ctx context.Context, tx *sql.Tx, clause string, args []any) (int, error) {
	var total int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*)`+jobListFrom+` WHERE `+clause, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("count jobs: %w", err)
	}
	return total, nil
}

func (r *SQLiteRepository) List(ctx context.Context, input ListInput) (JobPage, error) {
	return r.listJobs(ctx, input, false)
}

func (r *SQLiteRepository) ListAll(ctx context.Context, input ListInput) (JobPage, error) {
	return r.listJobs(ctx, input, true)
}

func (r *SQLiteRepository) listJobs(ctx context.Context, input ListInput, withOwner bool) (JobPage, error) {
	tx, err := r.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return JobPage{}, err
	}
	defer tx.Rollback()

	clause, args := jobListFilter(input, withOwner)
	total, err := countJobs(ctx, tx, clause, args)
	if err != nil {
		return JobPage{}, err
	}
	selectJobs, scan := jobSelect, scanJob
	if withOwner {
		selectJobs, scan = jobSelectOwner, scanJobOwner
	}
	query := selectJobs + ` WHERE ` + clause + ` ORDER BY j.created_at DESC, j.id DESC LIMIT ? OFFSET ?`
	rows, err := tx.QueryContext(ctx, query, append(args, input.Limit, input.Offset)...)
	if err != nil {
		return JobPage{}, fmt.Errorf("list jobs: %w", err)
	}
	defer rows.Close()
	items := make([]Job, 0, input.Limit)
	for rows.Next() {
		job, scanErr := scan(rows)
		if scanErr != nil {
			return JobPage{}, scanErr
		}
		items = append(items, job)
	}
	if err := rows.Err(); err != nil {
		return JobPage{}, err
	}
	if err := rows.Close(); err != nil {
		return JobPage{}, err
	}
	filesByJob, err := findPageJobFiles(ctx, tx, items)
	if err != nil {
		return JobPage{}, err
	}
	for index := range items {
		job := &items[index]
		if job.Status != "completed" {
			continue
		}
		if job.Result == nil {
			job.Result = map[string]any{}
		}
		if result, ok := job.Result.(map[string]any); ok {
			result["files"] = filesByJob[job.ID]
		}
	}
	return JobPage{Items: items, Total: total, Limit: input.Limit, Offset: input.Offset}, nil
}

func (r *SQLiteRepository) ListSummaries(ctx context.Context, input ListInput, withOwner bool) (JobSummaryPage, error) {
	tx, err := r.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return JobSummaryPage{}, err
	}
	defer tx.Rollback()

	clause, args := jobListFilter(input, withOwner)
	total, err := countJobs(ctx, tx, clause, args)
	if err != nil {
		return JobSummaryPage{}, err
	}
	username, displayName, from := `''`, `''`, jobListFrom
	if withOwner {
		username = `COALESCE(u.username_normalized, '')`
		displayName = `COALESCE(u.display_name, '')`
		from += ` LEFT JOIN users u ON u.id = j.user_id`
	}
	// Aggregate expiry only for jobs on this page.
	query := `WITH page AS (
		SELECT j.id, j.user_id, j.action, j.status, j.progress, j.created_at, j.updated_at, j.completed_at,
			w.title, w.author_name, w.content_type, w.cover_url,
			CASE WHEN json_valid(w.metadata_json) THEN CAST(json_extract(w.metadata_json, '$.durationMs') AS INTEGER) END AS duration_ms,
			CASE WHEN json_valid(w.metadata_json) THEN json_extract(w.metadata_json, '$.hashtags') END AS hashtags,
			` + username + ` AS username, ` + displayName + ` AS display_name
		` + from + ` WHERE ` + clause + ` ORDER BY j.created_at DESC, j.id DESC LIMIT ? OFFSET ?
	)
	SELECT j.id, j.action, j.status, j.progress, j.created_at, j.updated_at,
		j.title, j.author_name, j.content_type, j.cover_url, j.duration_ms, j.hashtags, j.username, j.display_name,
		` + jobMediaExpiryColumn + `, cover.id, cover.expires_at
	FROM page j LEFT JOIN files cover ON cover.id = (
		SELECT f.id FROM files f
		WHERE f.job_id = j.id AND f.user_id = j.user_id AND j.status = 'completed'
			AND f.kind IN ('image', 'animated', 'video') AND f.deleted_at IS NULL
			AND (f.expires_at IS NULL OR f.expires_at > ?)
		ORDER BY f.created_at, f.id LIMIT 1
	) ORDER BY j.created_at DESC, j.id DESC`
	rows, err := tx.QueryContext(ctx, query, append(args, input.Limit, input.Offset, time.Now().UTC().UnixMilli())...)
	if err != nil {
		return JobSummaryPage{}, fmt.Errorf("list job summaries: %w", err)
	}
	defer rows.Close()
	items := make([]JobSummary, 0, input.Limit)
	for rows.Next() {
		var item JobSummary
		var created, updated int64
		var title, author, workType, coverURL, hashtags, coverID sql.NullString
		var duration, expiry, coverExpiry sql.NullInt64
		if err := rows.Scan(&item.ID, &item.Action, &item.Status, &item.Progress, &created, &updated,
			&title, &author, &workType, &coverURL, &duration, &hashtags, &item.OwnerUsername, &item.OwnerDisplayName,
			&expiry, &coverID, &coverExpiry); err != nil {
			return JobSummaryPage{}, fmt.Errorf("scan job summary: %w", err)
		}
		item.CreatedAt, item.UpdatedAt = time.UnixMilli(created).UTC(), time.UnixMilli(updated).UTC()
		if title.Valid {
			work := WorkSummary{
				Type: workType.String, Title: title.String, AuthorName: author.String, DurationMS: duration.Int64,
				CoverURL: coverURL.String, CoverFileID: coverID.String,
			}
			_ = json.Unmarshal([]byte(hashtags.String), &work.Hashtags)
			if coverExpiry.Valid {
				value := time.UnixMilli(coverExpiry.Int64).UTC()
				work.CoverExpiresAt = &value
			}
			item.Work = &work
		}
		if expiry.Valid {
			value := time.UnixMilli(expiry.Int64).UTC()
			item.MediaExpiresAt = &value
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return JobSummaryPage{}, err
	}
	return JobSummaryPage{Items: items, Total: total, Limit: input.Limit, Offset: input.Offset}, nil
}

func (r *SQLiteRepository) Delete(ctx context.Context, userID, jobID string) error {
	return r.DeleteWithFiles(ctx, userID, jobID, nil)
}

// DeleteWithFiles keeps retries and worker claims outside file cleanup. The callback
// must only remove files; database work would wait on the transaction's connection.
func (r *SQLiteRepository) DeleteWithFiles(ctx context.Context, userID, jobID string, removeFile func(ownedfiles.File) error) error {
	conn, err := r.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	// Once physical cleanup starts, a client disconnect must not roll back the
	// database changes. Earlier queries still honor the request context.
	tx, err := conn.BeginTx(context.WithoutCancel(ctx), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Acquire SQLite's write lock before inspecting files or touching the disk.
	result, err := tx.ExecContext(ctx, `UPDATE jobs SET status = status WHERE id = ? AND user_id = ? AND status IN ('completed','failed','cancelled')`, jobID, userID)
	if err != nil {
		return fmt.Errorf("lock job for deletion: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		var status string
		err := tx.QueryRowContext(ctx, `SELECT status FROM jobs WHERE id = ? AND user_id = ?`, jobID, userID).Scan(&status)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return ErrNotDeletable
	}
	var owned []ownedfiles.File
	if removeFile != nil {
		rows, err := tx.QueryContext(ctx, `SELECT id, kind, relative_path FROM files WHERE job_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY created_at, id`, jobID, userID)
		if err != nil {
			return fmt.Errorf("list job files for deletion: %w", err)
		}
		for rows.Next() {
			file := ownedfiles.File{UserID: userID, JobID: jobID}
			if err := rows.Scan(&file.ID, &file.Kind, &file.RelativePath); err != nil {
				rows.Close()
				return fmt.Errorf("scan job file for deletion: %w", err)
			}
			owned = append(owned, file)
		}
		rowsErr := rows.Err()
		closeErr := rows.Close()
		if err := errors.Join(rowsErr, closeErr); err != nil {
			return fmt.Errorf("read job files for deletion: %w", err)
		}
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM job_steps WHERE job_id = ?`, jobID); err != nil {
		return fmt.Errorf("delete job steps: %w", err)
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM asr_calls WHERE job_id = ?`, jobID); err != nil {
		return fmt.Errorf("delete ASR calls: %w", err)
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM files WHERE job_id = ? AND user_id = ?`, jobID, userID); err != nil {
		return fmt.Errorf("delete job files: %w", err)
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM jobs WHERE id = ? AND user_id = ?`, jobID, userID); err != nil {
		return fmt.Errorf("delete job: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	for _, file := range owned {
		if err := removeFile(file); err != nil {
			return fmt.Errorf("%w: %w", ErrFileDeleteFailed, err)
		}
	}
	return tx.Commit()
}

func (r *SQLiteRepository) Stats(ctx context.Context, now time.Time) (Stats, error) {
	stats := Stats{ByStatus: map[string]int{}, ByDay: []DayCount{}}
	if err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM jobs`).Scan(&stats.Total); err != nil {
		return Stats{}, fmt.Errorf("count jobs: %w", err)
	}
	now = now.In(taskQuotaLocation)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, taskQuotaLocation)
	tomorrowStart := todayStart.AddDate(0, 0, 1)
	if err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM jobs WHERE created_at >= ? AND created_at < ?`,
		millis(todayStart), millis(tomorrowStart)).Scan(&stats.Today); err != nil {
		return Stats{}, fmt.Errorf("count today jobs: %w", err)
	}
	rows, err := r.db.QueryContext(ctx, `SELECT status, COUNT(*) FROM jobs GROUP BY status`)
	if err != nil {
		return Stats{}, fmt.Errorf("count jobs by status: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var status string
		var count int
		if err := rows.Scan(&status, &count); err != nil {
			return Stats{}, fmt.Errorf("scan job status count: %w", err)
		}
		stats.ByStatus[status] = count
	}
	if err := rows.Err(); err != nil {
		return Stats{}, err
	}
	_, offsetSeconds := now.Zone()
	dayRows, err := r.db.QueryContext(ctx, `SELECT date(created_at/1000 + ?, 'unixepoch') AS day, COUNT(*)
		FROM jobs WHERE created_at >= ? AND created_at < ? GROUP BY day`,
		offsetSeconds, millis(todayStart.AddDate(0, 0, -13)), millis(tomorrowStart))
	if err != nil {
		return Stats{}, fmt.Errorf("count jobs by day: %w", err)
	}
	defer dayRows.Close()
	byDay := map[string]int{}
	for dayRows.Next() {
		var day string
		var count int
		if err := dayRows.Scan(&day, &count); err != nil {
			return Stats{}, fmt.Errorf("scan job day count: %w", err)
		}
		byDay[day] = count
	}
	if err := dayRows.Err(); err != nil {
		return Stats{}, err
	}
	for offset := 13; offset >= 0; offset-- {
		day := todayStart.AddDate(0, 0, -offset).Format(time.DateOnly)
		stats.ByDay = append(stats.ByDay, DayCount{Day: day, Count: byDay[day]})
	}
	return stats, nil
}

func (r *SQLiteRepository) CreateInfo(ctx context.Context, job Job) error {
	return r.create(ctx, job, true, 0)
}

func (r *SQLiteRepository) CreateQueued(ctx context.Context, job Job) error {
	return r.create(ctx, job, false, 0)
}

func (r *SQLiteRepository) CreateJob(ctx context.Context, job Job, dailyTaskLimit int) error {
	return r.create(ctx, job, job.Action == "info", dailyTaskLimit)
}

func (r *SQLiteRepository) create(ctx context.Context, job Job, started bool, dailyTaskLimit int) error {
	if dailyTaskLimit < 0 {
		return ErrInvalidOptions
	}
	var startedAt any
	if started {
		startedAt = job.CreatedAt.UnixMilli()
	}
	options, err := json.Marshal(jobOptions{KeepVideo: job.KeepVideo, LanguageHints: job.LanguageHints, Hotwords: job.Hotwords, ASRProvider: job.ASRProvider})
	if err != nil {
		return err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `INSERT INTO jobs(id, user_id, input_text, input_url, action, status,
		progress, status_message, idempotency_key, force_refresh, created_at, updated_at, started_at, options_json)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, job.ID, job.UserID, job.InputText, job.InputURL,
		job.Action, job.Status, job.Progress, job.StatusMessage, job.IdempotencyKey, boolInt(job.ForceRefresh),
		job.CreatedAt.UnixMilli(), job.UpdatedAt.UnixMilli(), startedAt, string(options))
	if err != nil {
		return fmt.Errorf("create job: %w", err)
	}
	// An idempotency conflict is resolved before counting a new task. A quota
	// rejection rolls back the insert together with any other write in this transaction.
	if err := countCDKTask(ctx, tx, job.UserID); err != nil {
		return err
	}
	if err := countNewTask(ctx, tx, job.UserID, job.CreatedAt, dailyTaskLimit); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *SQLiteRepository) CompleteInfo(ctx context.Context, jobID, owner string, work resolver.Work, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET work_id = ?, status = 'completed', progress = 100,
		status_message = '作品信息解析完成', completed_at = ?, updated_at = ?, error_code = NULL, error_message = NULL,
		lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
		WHERE id = ? AND status = 'resolving' AND COALESCE(lease_owner, '') = ?`,
		work.ID, at.UnixMilli(), at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("complete info job: %w", err)
	}
	return changed(result)
}

func (r *SQLiteRepository) Fail(ctx context.Context, jobID, owner, code, message string, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'failed', progress = 100, status_message = ?,
		error_code = ?, error_message = ?, completed_at = ?, updated_at = ?, lease_owner=NULL, lease_expires_at=NULL, heartbeat_at=NULL
		WHERE id = ? AND COALESCE(lease_owner, '') = ? AND status IN ('resolving','downloading','extracting','transcribing','postprocessing')`,
		message, code, message, at.UnixMilli(), at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("fail job: %w", err)
	}
	return changed(result)
}

// A soft-deleted file still marks the task expired if it was cleaned up at or
// after its deadline and was still present when the job completed.
const jobMediaExpiryColumn = `CASE WHEN j.status = 'completed' THEN (
	SELECT MIN(f.expires_at) FROM files f
	WHERE f.job_id = j.id AND f.user_id = j.user_id AND f.kind IN ('video', 'image', 'animated', 'music')
		AND (f.deleted_at IS NULL OR (f.deleted_at >= f.expires_at AND f.deleted_at >= COALESCE(j.completed_at, j.created_at)))
) END`

const jobSelectColumns = `SELECT j.id, j.user_id, j.input_text, j.input_url, j.action, j.status, j.progress,
		j.status_message, j.idempotency_key, j.force_refresh, j.error_code, j.error_message,
		j.created_at, j.updated_at, j.completed_at, j.attempt_count, j.max_attempts, j.lease_owner, j.result_json, j.options_json,
		w.id, w.douyin_work_id, w.content_type, w.canonical_url, w.author_id, w.author_name,
		w.title, w.description, w.cover_url, w.published_at, w.metadata_json, w.resolver_name, w.resolver_version, w.resolved_at,
		` + jobMediaExpiryColumn + `
`
const jobSelect = jobSelectColumns + `FROM jobs j LEFT JOIN works w ON w.id = j.work_id`
const jobSelectOwner = jobSelectColumns + `, u.username_normalized, u.display_name
		FROM jobs j LEFT JOIN works w ON w.id = j.work_id LEFT JOIN users u ON u.id = j.user_id`

func (r *SQLiteRepository) find(ctx context.Context, where string, args ...any) (Job, error) {
	query := jobSelect + ` WHERE ` + where
	row := r.db.QueryRowContext(ctx, query, args...)
	return scanJob(row)
}

func scanJob(row scanner) (Job, error) {
	return scanJobFields(row, false)
}

func (r *SQLiteRepository) findOwner(ctx context.Context, where string, args ...any) (Job, error) {
	row := r.db.QueryRowContext(ctx, jobSelectOwner+` WHERE `+where, args...)
	return scanJobOwner(row)
}

func scanJobOwner(row scanner) (Job, error) {
	return scanJobFields(row, true)
}

type jobOptions struct {
	KeepVideo     bool     `json:"keepVideo"`
	LanguageHints []string `json:"languageHints"`
	Hotwords      []string `json:"hotwords"`
	ASRProvider   string   `json:"asrProvider,omitempty"`
}

func scanJobFields(row scanner, withOwner bool) (Job, error) {
	var job Job
	var force int
	var errorCode, errorMessage sql.NullString
	var created, updated int64
	var completed, mediaExpiry sql.NullInt64
	var leaseOwner sql.NullString
	var resultJSON sql.NullString
	var optionsJSON string
	var workID, douyinID, kind, canonical, authorID, authorName, title, description, cover, metadata, resolverName, resolverVersion sql.NullString
	var published, resolved sql.NullInt64
	dest := []any{&job.ID, &job.UserID, &job.InputText, &job.InputURL, &job.Action, &job.Status, &job.Progress,
		&job.StatusMessage, &job.IdempotencyKey, &force, &errorCode, &errorMessage, &created, &updated, &completed,
		&job.AttemptCount, &job.MaxAttempts, &leaseOwner, &resultJSON, &optionsJSON,
		&workID, &douyinID, &kind, &canonical, &authorID, &authorName, &title, &description, &cover, &published, &metadata,
		&resolverName, &resolverVersion, &resolved, &mediaExpiry}
	if withOwner {
		dest = append(dest, &job.OwnerUsername, &job.OwnerDisplayName)
	}
	err := row.Scan(dest...)
	if errors.Is(err, sql.ErrNoRows) {
		return Job{}, ErrNotFound
	}
	if err != nil {
		return Job{}, fmt.Errorf("find job: %w", err)
	}
	job.ForceRefresh, job.ErrorCode, job.ErrorMessage = force == 1, errorCode.String, errorMessage.String
	job.LeaseOwner = leaseOwner.String
	if resultJSON.Valid {
		var result map[string]any
		if json.Unmarshal([]byte(resultJSON.String), &result) == nil {
			job.Result = result
		}
	}
	var options jobOptions
	if json.Unmarshal([]byte(optionsJSON), &options) == nil {
		job.KeepVideo, job.LanguageHints, job.Hotwords = options.KeepVideo, options.LanguageHints, options.Hotwords
		job.ASRProvider = options.ASRProvider
	}
	if errorCode.Valid {
		job.Error = &JobError{Code: errorCode.String, Message: errorMessage.String}
	}
	job.CreatedAt, job.UpdatedAt = time.UnixMilli(created).UTC(), time.UnixMilli(updated).UTC()
	if mediaExpiry.Valid {
		value := time.UnixMilli(mediaExpiry.Int64).UTC()
		job.MediaExpiresAt = &value
	}
	if completed.Valid {
		value := time.UnixMilli(completed.Int64).UTC()
		job.CompletedAt = &value
	}
	if workID.Valid {
		work := resolver.Work{ID: workID.String, DouyinWorkID: douyinID.String, Type: kind.String, CanonicalURL: canonical.String,
			AuthorID: authorID.String, AuthorName: authorName.String, Title: title.String, Description: description.String,
			CoverURL: cover.String, ResolverName: resolverName.String, ResolverVersion: resolverVersion.String,
			ResolvedAt: time.UnixMilli(resolved.Int64).UTC()}
		if published.Valid {
			value := time.UnixMilli(published.Int64).UTC()
			work.PublishedAt = &value
		}
		var extra struct {
			VideoURL    string           `json:"videoUrl"`
			DurationMS  int64            `json:"durationMs"`
			Width       int              `json:"width"`
			Height      int              `json:"height"`
			Images      []resolver.Image `json:"images"`
			Hashtags    []string         `json:"hashtags"`
			MusicURL    string           `json:"musicUrl"`
			MusicTitle  string           `json:"musicTitle"`
			MusicArtist string           `json:"musicArtist"`

			VideoURLCandidates []string `json:"videoUrlCandidates"`
			MusicURLCandidates []string `json:"musicUrlCandidates"`
			CoverURLCandidates []string `json:"coverUrlCandidates"`
		}
		if metadata.Valid && json.Unmarshal([]byte(metadata.String), &extra) == nil {
			work.VideoURL, work.DurationMS, work.Width, work.Height = extra.VideoURL, extra.DurationMS, extra.Width, extra.Height
			work.Images, work.Hashtags = extra.Images, extra.Hashtags
			work.MusicURL, work.MusicTitle, work.MusicArtist = extra.MusicURL, extra.MusicTitle, extra.MusicArtist
			work.VideoURLCandidates, work.MusicURLCandidates = extra.VideoURLCandidates, extra.MusicURLCandidates
			work.CoverURLCandidates = extra.CoverURLCandidates
		}
		job.Work = &work
		if job.Status == "completed" && job.Result == nil {
			job.Result = map[string]any{"workId": work.ID}
		}
	}
	return job, nil
}

func escapeLike(value string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(value)
}

func (r *SQLiteRepository) ClaimNext(ctx context.Context, owner string, now time.Time, lease time.Duration) (Job, error) {
	var id string
	err := r.db.QueryRowContext(ctx, `UPDATE jobs SET status = 'resolving', progress = 5, status_message = '正在读取作品信息',
		attempt_count = attempt_count + 1, lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
		started_at = COALESCE(started_at, ?), retry_at = NULL, updated_at = ?
		WHERE id = (SELECT id FROM jobs WHERE (status = 'queued' OR (status = 'retry_wait' AND retry_at <= ?))
		AND attempt_count < max_attempts ORDER BY created_at LIMIT 1) AND (status = 'queued' OR status = 'retry_wait') RETURNING id`,
		owner, now.Add(lease).UnixMilli(), now.UnixMilli(), now.UnixMilli(), now.UnixMilli(), now.UnixMilli()).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return Job{}, ErrNotFound
	}
	if err != nil {
		return Job{}, fmt.Errorf("claim queued job: %w", err)
	}
	return r.find(ctx, `j.id = ?`, id)
}

func (r *SQLiteRepository) Heartbeat(ctx context.Context, jobID, owner string, now time.Time, lease time.Duration) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
		WHERE id = ? AND lease_owner = ? AND status IN ('resolving','downloading','extracting','transcribing','postprocessing')`,
		now.UnixMilli(), now.Add(lease).UnixMilli(), now.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("heartbeat job: %w", err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) SetResolved(ctx context.Context, jobID, owner string, work resolver.Work, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET work_id = ?, status = 'downloading', progress = 30,
		status_message = '正在下载媒体', updated_at = ? WHERE id = ? AND lease_owner = ? AND status = 'resolving'`, work.ID, at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("set job resolved: %w", err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) SetStage(ctx context.Context, jobID, owner, status string, progress int, message string, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = ?, progress = ?, status_message = ?, updated_at = ?
		WHERE id = ? AND lease_owner = ?`, status, progress, message, at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("set job stage: %w", err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) RequeueInterruptedResolve(ctx context.Context, jobID, owner string, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'queued', progress = 0, status_message = '等待继续解析',
		attempt_count = MAX(0, attempt_count - 1), lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
		WHERE id = ? AND lease_owner = ? AND status = 'resolving'`, at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("requeue interrupted resolve: %w", err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) CompleteDownload(ctx context.Context, jobID, owner, fileID string, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'completed', progress = 100, status_message = '媒体下载完成',
		completed_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
		error_code = NULL, error_message = NULL WHERE id = ? AND lease_owner = ? AND status = 'downloading'`, at.UnixMilli(), at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("complete download job %s: %w", fileID, err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}
func (r *SQLiteRepository) CompleteTranscription(ctx context.Context, jobID, owner string, result map[string]any, message string, at time.Time) error {
	encoded, err := json.Marshal(result)
	if err != nil {
		return err
	}
	dbResult, err := r.db.ExecContext(ctx, `UPDATE jobs SET status='completed', progress=100, status_message=?, result_json=?, completed_at=?, updated_at=?, lease_owner=NULL, lease_expires_at=NULL, heartbeat_at=NULL, error_code=NULL, error_message=NULL WHERE id=? AND lease_owner=? AND status='postprocessing'`, message, string(encoded), at.UnixMilli(), at.UnixMilli(), jobID, owner)
	if err != nil {
		return err
	}
	if changed(dbResult) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) RetryLater(ctx context.Context, jobID, owner, code, message string, retryAt, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = CASE WHEN attempt_count >= max_attempts THEN 'failed' ELSE 'retry_wait' END,
		progress = CASE WHEN attempt_count >= max_attempts THEN 100 ELSE progress END, status_message = ?, error_code = ?, error_message = ?,
		retry_at = CASE WHEN attempt_count >= max_attempts THEN NULL ELSE ? END, completed_at = CASE WHEN attempt_count >= max_attempts THEN ? ELSE NULL END,
		lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ? WHERE id = ? AND lease_owner = ?`,
		message, code, message, retryAt.UnixMilli(), at.UnixMilli(), at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("schedule job retry: %w", err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) CancelOwned(ctx context.Context, jobID, owner, message string, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'cancelled', progress = 100, status_message = ?,
		cancel_requested_at = ?, completed_at = ?, lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
		WHERE id = ? AND lease_owner = ?`, message, at.UnixMilli(), at.UnixMilli(), at.UnixMilli(), jobID, owner)
	if err != nil {
		return fmt.Errorf("cancel owned job: %w", err)
	}
	if changed(result) != nil {
		return ErrLeaseLost
	}
	return nil
}

func (r *SQLiteRepository) Cancel(ctx context.Context, userID, jobID string, at time.Time) (bool, error) {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'cancelled', progress = 100, status_message = '任务已取消',
		cancel_requested_at = ?, completed_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
		WHERE id = ? AND user_id = ? AND status IN ('queued','retry_wait')`, at.UnixMilli(), at.UnixMilli(), at.UnixMilli(), jobID, userID)
	if err != nil {
		return false, fmt.Errorf("cancel job: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	if count > 0 {
		return true, nil
	}
	var exists int
	var status string
	err = r.db.QueryRowContext(ctx, `SELECT 1, status FROM jobs WHERE id = ? AND user_id = ?`, jobID, userID).Scan(&exists, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	return false, ErrNotCancellable
}

func (r *SQLiteRepository) Retry(ctx context.Context, userID, jobID string, at time.Time) error {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'queued', progress = 0, status_message = '等待处理',
		attempt_count = 0, error_code = NULL, error_message = NULL, completed_at = NULL, retry_at = NULL, cancel_requested_at = NULL, updated_at = ?
		WHERE id = ? AND user_id = ? AND status IN ('failed','cancelled')`, at.UnixMilli(), jobID, userID)
	if err != nil {
		return fmt.Errorf("retry job: %w", err)
	}
	if changed(result) != nil {
		if _, findErr := r.FindByID(ctx, userID, jobID); errors.Is(findErr, ErrNotFound) {
			return ErrNotFound
		}
		return ErrNotRetryable
	}
	return nil
}

func (r *SQLiteRepository) Recover(ctx context.Context, now time.Time) (int64, error) {
	// 已提交供应商任务的 transcribing 作业不能直接重放，否则可能重复计费；保留失败状态供人工核对供应商任务 ID 后重试。
	if _, err := r.db.ExecContext(ctx, `UPDATE jobs SET status='failed', progress=100, status_message='ASR 状态需人工恢复',
		error_code='ASR_RECOVERY_REQUIRED', error_message='ASR 状态需人工恢复', completed_at=?, lease_owner=NULL,
		lease_expires_at=NULL, heartbeat_at=NULL, updated_at=? WHERE status='transcribing' AND lease_expires_at < ?
		AND EXISTS (SELECT 1 FROM asr_calls WHERE asr_calls.job_id=jobs.id AND provider_task_id IS NOT NULL AND status IN ('submitted','running'))`, now.UnixMilli(), now.UnixMilli(), now.UnixMilli()); err != nil {
		return 0, fmt.Errorf("mark ASR recovery required: %w", err)
	}
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = CASE WHEN attempt_count >= max_attempts THEN 'failed' ELSE 'queued' END,
		progress = CASE WHEN attempt_count >= max_attempts THEN 100 ELSE 0 END,
		status_message = CASE WHEN attempt_count >= max_attempts THEN '任务恢复次数已耗尽' ELSE '服务恢复后重新排队' END,
		error_code = CASE WHEN attempt_count >= max_attempts THEN 'JOB_RECOVERY_EXHAUSTED' ELSE error_code END,
		error_message = CASE WHEN attempt_count >= max_attempts THEN '任务恢复次数已耗尽' ELSE error_message END,
		completed_at = CASE WHEN attempt_count >= max_attempts THEN ? ELSE NULL END,
		lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
		WHERE status IN ('resolving','downloading','extracting','transcribing','postprocessing') AND lease_expires_at < ?`, now.UnixMilli(), now.UnixMilli(), now.UnixMilli())
	if err != nil {
		return 0, fmt.Errorf("recover expired jobs: %w", err)
	}
	return result.RowsAffected()
}

func (r *SQLiteRepository) FailExhaustedQueued(ctx context.Context, at time.Time) (int64, error) {
	result, err := r.db.ExecContext(ctx, `UPDATE jobs SET status = 'failed', progress = 100, status_message = '任务重试次数已耗尽',
		error_code = 'JOB_RETRY_EXHAUSTED', error_message = '任务重试次数已耗尽', completed_at = ?, updated_at = ?
		WHERE status IN ('queued','retry_wait') AND attempt_count >= max_attempts`, at.UnixMilli(), at.UnixMilli())
	if err != nil {
		return 0, fmt.Errorf("fail exhausted queued jobs: %w", err)
	}
	return result.RowsAffected()
}

func (r *SQLiteRepository) BeginStep(ctx context.Context, step Step) error {
	details, err := json.Marshal(step.Details)
	if err != nil {
		return err
	}
	_, err = r.db.ExecContext(ctx, `INSERT INTO job_steps(id, job_id, step_name, attempt, status, started_at, details_json)
		VALUES (?, ?, ?, ?, 'running', ?, ?)`, step.ID, step.JobID, step.Name, step.Attempt, step.StartedAt.UnixMilli(), string(details))
	if err != nil {
		return fmt.Errorf("begin job step: %w", err)
	}
	return nil
}

func (r *SQLiteRepository) FinishStep(ctx context.Context, stepID, status, code, message string, details map[string]any, at time.Time) error {
	encoded, err := json.Marshal(details)
	if err != nil {
		return err
	}
	result, err := r.db.ExecContext(ctx, `UPDATE job_steps SET status = ?, completed_at = ?, details_json = ?, error_code = ?, error_message = ? WHERE id = ? AND status = 'running'`,
		status, at.UnixMilli(), string(encoded), nullText(code), nullText(message), stepID)
	if err != nil {
		return fmt.Errorf("finish job step: %w", err)
	}
	return changed(result)
}

func (r *SQLiteRepository) FindFiles(ctx context.Context, userID, jobID string) ([]JobFile, error) {
	return findJobFiles(ctx, r.db, userID, jobID)
}

type jobFileQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func findPageJobFiles(ctx context.Context, querier jobFileQuerier, jobs []Job) (map[string][]JobFile, error) {
	filesByJob := make(map[string][]JobFile)
	var conditions []string
	var args []any
	for _, job := range jobs {
		if job.Status == "completed" {
			conditions = append(conditions, "(job_id = ? AND user_id = ?)")
			args = append(args, job.ID, job.UserID)
		}
	}
	if len(conditions) == 0 {
		return filesByJob, nil
	}
	rows, err := querier.QueryContext(ctx, `SELECT job_id, id, kind, original_name, mime_type, size_bytes, expires_at
		FROM files WHERE deleted_at IS NULL AND (`+strings.Join(conditions, " OR ")+`) ORDER BY created_at`, args...)
	if err != nil {
		return nil, fmt.Errorf("find page job files: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var jobID string
		var item JobFile
		var expires sql.NullInt64
		if err := rows.Scan(&jobID, &item.ID, &item.Kind, &item.Name, &item.MIMEType, &item.SizeBytes, &expires); err != nil {
			return nil, err
		}
		if expires.Valid {
			value := time.UnixMilli(expires.Int64).UTC()
			item.ExpiresAt = &value
		}
		filesByJob[jobID] = append(filesByJob[jobID], item)
	}
	return filesByJob, rows.Err()
}

func findJobFiles(ctx context.Context, querier jobFileQuerier, userID, jobID string) ([]JobFile, error) {
	rows, err := querier.QueryContext(ctx, `SELECT id, kind, original_name, mime_type, size_bytes, expires_at FROM files WHERE user_id = ? AND job_id = ? AND deleted_at IS NULL ORDER BY created_at`, userID, jobID)
	if err != nil {
		return nil, fmt.Errorf("find job files: %w", err)
	}
	defer rows.Close()
	var items []JobFile
	for rows.Next() {
		var item JobFile
		var expires sql.NullInt64
		if err := rows.Scan(&item.ID, &item.Kind, &item.Name, &item.MIMEType, &item.SizeBytes, &expires); err != nil {
			return nil, err
		}
		if expires.Valid {
			value := time.UnixMilli(expires.Int64).UTC()
			item.ExpiresAt = &value
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (r *SQLiteRepository) DeleteFileRecord(ctx context.Context, fileID string) error {
	_, err := r.db.ExecContext(ctx, `DELETE FROM files WHERE id = ?`, fileID)
	return err
}

// DeleteFilesByJob 批量删除任务的全部文件索引记录（物理文件由调用方 best-effort 清理）。
// 用于重试前的过期副本清理：单条 SQL 替代逐条 DeleteFileRecord，避免大量顺序往返。
func (r *SQLiteRepository) DeleteFilesByJob(ctx context.Context, userID, jobID string) error {
	_, err := r.db.ExecContext(ctx, `DELETE FROM files WHERE job_id = ? AND user_id = ?`, jobID, userID)
	if err != nil {
		return fmt.Errorf("delete job files: %w", err)
	}
	return nil
}
func (r *SQLiteRepository) DeleteFilesByKind(ctx context.Context, jobID, kind string) error {
	_, err := r.db.ExecContext(ctx, `DELETE FROM files WHERE job_id = ? AND kind = ? AND deleted_at IS NOT NULL`, jobID, kind)
	return err
}

func changed(result sql.Result) error {
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrNotFound
	}
	return nil
}
func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}
func millis(value time.Time) int64 { return value.UTC().UnixMilli() }
func nullText(value string) any {
	if value == "" {
		return nil
	}
	return value
}
