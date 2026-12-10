-- nested custom course categories
ALTER TABLE course_categories ADD COLUMN parent_id INTEGER REFERENCES course_categories(id) ON DELETE CASCADE;
