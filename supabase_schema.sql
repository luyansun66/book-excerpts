-- Run this in Supabase SQL Editor: https://vnbudeahnuysdbqxtzgk.supabase.co → SQL Editor

-- Categories table
CREATE TABLE IF NOT EXISTS categories (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER DEFAULT 0,
  color TEXT,
  PRIMARY KEY (user_id, id)
);

-- Books table
CREATE TABLE IF NOT EXISTS books (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT DEFAULT '',
  cover_type TEXT,
  cover_data TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);

-- Quotes table
CREATE TABLE IF NOT EXISTS quotes (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  text TEXT NOT NULL,
  thought TEXT DEFAULT '',
  page TEXT,
  chapter TEXT,
  date TEXT NOT NULL,
  created_at TEXT,
  is_favorite BOOLEAN DEFAULT FALSE,
  viewed_at TEXT,
  color TEXT,
  text_mark_color TEXT,
  thought_mark_color TEXT,
  "order" INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, id)
);

-- 已有库补列（新建库上面那几列已经在了，重复执行也安全）
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS color TEXT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS text_mark_color TEXT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS thought_mark_color TEXT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS chapter TEXT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS created_at TEXT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN DEFAULT FALSE;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS viewed_at TEXT;

-- 旧版三张表都把 id 单独设为主键。预置分类在不同账号间复用 cat-lit 等 ID，
-- 第二个账号 upsert 时会撞到第一个账号的行并被 RLS 拒绝。主键改为账号内唯一；
-- 这里会保留已有数据，并且可重复执行。
DO $$
DECLARE
  current_pk TEXT;
BEGIN
  SELECT conname INTO current_pk
  FROM pg_constraint
  WHERE conrelid = 'public.categories'::regclass AND contype = 'p';

  IF current_pk IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.categories'::regclass
      AND conname = current_pk
      AND pg_get_constraintdef(oid) = 'PRIMARY KEY (user_id, id)'
  ) THEN
    EXECUTE format('ALTER TABLE public.categories DROP CONSTRAINT %I', current_pk);
    current_pk := NULL;
  END IF;

  IF current_pk IS NULL THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_pkey PRIMARY KEY (user_id, id);
  END IF;
END $$;

DO $$
DECLARE
  current_pk TEXT;
BEGIN
  SELECT conname INTO current_pk
  FROM pg_constraint
  WHERE conrelid = 'public.books'::regclass AND contype = 'p';

  IF current_pk IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.books'::regclass
      AND conname = current_pk
      AND pg_get_constraintdef(oid) = 'PRIMARY KEY (user_id, id)'
  ) THEN
    EXECUTE format('ALTER TABLE public.books DROP CONSTRAINT %I', current_pk);
    current_pk := NULL;
  END IF;

  IF current_pk IS NULL THEN
    ALTER TABLE public.books
      ADD CONSTRAINT books_pkey PRIMARY KEY (user_id, id);
  END IF;
END $$;

DO $$
DECLARE
  current_pk TEXT;
BEGIN
  SELECT conname INTO current_pk
  FROM pg_constraint
  WHERE conrelid = 'public.quotes'::regclass AND contype = 'p';

  IF current_pk IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.quotes'::regclass
      AND conname = current_pk
      AND pg_get_constraintdef(oid) = 'PRIMARY KEY (user_id, id)'
  ) THEN
    EXECUTE format('ALTER TABLE public.quotes DROP CONSTRAINT %I', current_pk);
    current_pk := NULL;
  END IF;

  IF current_pk IS NULL THEN
    ALTER TABLE public.quotes
      ADD CONSTRAINT quotes_pkey PRIMARY KEY (user_id, id);
  END IF;
END $$;

-- Indexes for faster queries
CREATE INDEX IF NOT EXISTS idx_categories_user ON categories(user_id);
CREATE INDEX IF NOT EXISTS idx_books_user ON books(user_id);
CREATE INDEX IF NOT EXISTS idx_books_category ON books(category_id);
CREATE INDEX IF NOT EXISTS idx_quotes_user ON quotes(user_id);
CREATE INDEX IF NOT EXISTS idx_quotes_book ON quotes(book_id);

-- Enable Row Level Security
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE books ENABLE ROW LEVEL SECURITY;
ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;

-- RLS policies: users can only access their own data
DROP POLICY IF EXISTS "Users manage own categories" ON categories;
CREATE POLICY "Users manage own categories" ON categories
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users manage own books" ON books;
CREATE POLICY "Users manage own books" ON books
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users manage own quotes" ON quotes;
CREATE POLICY "Users manage own quotes" ON quotes
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 让 PostgREST 立即看到新的组合主键。
NOTIFY pgrst, 'reload schema';
