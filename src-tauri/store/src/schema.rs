// The database as the migrations in ../migrations leave it. Checked against
// the migrations by `schema_matches_migrations` in store.rs: a column added
// to a migration and not here (or the reverse) fails `cargo test`.

diesel::table! {
    exercises (id) {
        id -> Text,
        name -> Text,
        category -> Text,
        metric -> Text,
        muscles -> Text,
        built_in -> Bool,
        guide -> Nullable<Text>,
    }
}

diesel::table! {
    personal_records (id) {
        id -> Text,
        exercise_id -> Text,
        kind -> Text,
        value -> Double,
        reps -> Nullable<Integer>,
        date -> Text,
        session_id -> Nullable<Text>,
        note -> Nullable<Text>,
        manual -> Bool,
    }
}

diesel::table! {
    session_entries (id) {
        id -> Text,
        session_id -> Text,
        exercise_id -> Text,
        position -> Integer,
        note -> Nullable<Text>,
    }
}

diesel::table! {
    sessions (id) {
        id -> Text,
        name -> Text,
        date -> Text,
        finished_at -> Nullable<Text>,
        template_id -> Nullable<Text>,
        note -> Nullable<Text>,
        heart_rate -> Nullable<Text>,
        program -> Nullable<Text>,
    }
}

diesel::table! {
    settings (key) {
        key -> Text,
        value -> Text,
    }
}

diesel::table! {
    workout_sets (id) {
        id -> Text,
        entry_id -> Text,
        session_id -> Text,
        position -> Integer,
        weight -> Nullable<Double>,
        reps -> Nullable<Integer>,
        seconds -> Nullable<Double>,
        meters -> Nullable<Double>,
        rpe -> Nullable<Double>,
        done -> Bool,
        target_weight -> Nullable<Double>,
        target_reps -> Nullable<Integer>,
        target_seconds -> Nullable<Integer>,
        target_meters -> Nullable<Integer>,
        note -> Nullable<Text>,
    }
}

diesel::table! {
    programs (id) {
        id -> Text,
        template -> Text,
        saved_at -> Text,
        one_off -> Bool,
    }
}

diesel::table! {
    calendar (id) {
        id -> Text,
        date -> Text,
        template_id -> Text,
        note -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    mimir_items (id) {
        id -> Text,
        seq -> Integer,
        body -> Text,
        chat_id -> Text,
    }
}

diesel::table! {
    mimir_messages (id) {
        id -> Text,
        seq -> Integer,
        body -> Text,
        chat_id -> Text,
    }
}

diesel::table! {
    mimir_chats (id) {
        id -> Text,
        title -> Text,
        created_at -> Text,
        answering -> Bool,
    }
}

diesel::table! {
    mimir_memories (id) {
        id -> Text,
        text -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    thesis_versions (id) {
        id -> Text,
        written_at -> Text,
        edited_by -> Text,
        title -> Text,
        body -> Text,
        reason -> Nullable<Text>,
    }
}

diesel::table! {
    weekly_goals (id) {
        id -> Text,
        week_from -> Text,
        written_at -> Text,
        text -> Text,
        targets -> Text,
        reason -> Nullable<Text>,
    }
}

diesel::table! {
    documents (id) {
        id -> Text,
        created_at -> Text,
        document_date -> Nullable<Text>,
        title -> Text,
        kind -> Text,
        note -> Nullable<Text>,
        filename -> Text,
        media_type -> Text,
        summary -> Nullable<Text>,
        values_json -> Text,
        status -> Text,
        error -> Nullable<Text>,
        model -> Nullable<Text>,
    }
}

diesel::table! {
    blobs (store, key) {
        store -> Text,
        key -> Text,
        title -> Text,
        mime -> Text,
        created_at -> Text,
        bytes -> Binary,
    }
}

diesel::joinable!(session_entries -> sessions (session_id));
diesel::joinable!(workout_sets -> session_entries (entry_id));

diesel::allow_tables_to_appear_in_same_query!(
    exercises,
    personal_records,
    session_entries,
    sessions,
    settings,
    workout_sets,
    programs,
    mimir_items,
    mimir_messages,
    mimir_chats,
    mimir_memories,
    calendar,
    thesis_versions,
    weekly_goals,
    documents,
    blobs,
);
