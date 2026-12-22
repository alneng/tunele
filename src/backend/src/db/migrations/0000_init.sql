CREATE TYPE "public"."playlist_source" AS ENUM('main', 'spotify');--> statement-breakpoint
CREATE TABLE "game_plays" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_sub" text NOT NULL,
	"game_id" bigint NOT NULL,
	"score" integer NOT NULL,
	"has_started" boolean NOT NULL,
	"has_finished" boolean NOT NULL,
	"guess_list" jsonb NOT NULL,
	CONSTRAINT "game_plays_user_game" UNIQUE("user_sub","game_id")
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"playlist_id" bigint NOT NULL,
	"game_number" integer NOT NULL,
	"game_date" date NOT NULL,
	"track_id" bigint NOT NULL,
	"preview_url" text NOT NULL,
	"stats" integer[] DEFAULT '{0,0,0,0,0,0,0}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "games_playlist_date" UNIQUE("playlist_id","game_date"),
	CONSTRAINT "games_playlist_number" UNIQUE("playlist_id","game_number")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"google_sub" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"last_login_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"user_sub" text NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"google_refresh_token" text NOT NULL,
	"ip_address" "inet",
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_accessed" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"spotify_id" text NOT NULL,
	"spotify_external_url" text NOT NULL,
	"song" text NOT NULL,
	"artists" text[] NOT NULL,
	"album_cover" text NOT NULL,
	"preview_url" text,
	"preview_unavailable" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tracks_spotify_id_unique" UNIQUE("spotify_id"),
	CONSTRAINT "tracks_preview_check" CHECK ("tracks"."preview_unavailable" = false OR "tracks"."preview_url" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "playlist_resets" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"playlist_id" bigint NOT NULL,
	"reset_at" timestamp with time zone NOT NULL,
	"spotify_snapshot_id" text,
	CONSTRAINT "playlist_resets_uniq" UNIQUE("playlist_id","reset_at")
);
--> statement-breakpoint
CREATE TABLE "playlist_tracks" (
	"playlist_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"track_id" bigint NOT NULL,
	CONSTRAINT "playlist_tracks_playlist_id_position_pk" PRIMARY KEY("playlist_id","position")
);
--> statement-breakpoint
CREATE TABLE "playlists" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"source" "playlist_source" NOT NULL,
	"spotify_playlist_id" text,
	"spotify_snapshot_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playlists_spotify_playlist_id_unique" UNIQUE("spotify_playlist_id"),
	CONSTRAINT "playlists_source_check" CHECK (("playlists"."source" = 'main' AND "playlists"."spotify_playlist_id" IS NULL) OR ("playlists"."source" = 'spotify' AND "playlists"."spotify_playlist_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "game_plays" ADD CONSTRAINT "game_plays_user_sub_users_google_sub_fk" FOREIGN KEY ("user_sub") REFERENCES "public"."users"("google_sub") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_plays" ADD CONSTRAINT "game_plays_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_sub_users_google_sub_fk" FOREIGN KEY ("user_sub") REFERENCES "public"."users"("google_sub") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_resets" ADD CONSTRAINT "playlist_resets_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD CONSTRAINT "playlist_tracks_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD CONSTRAINT "playlist_tracks_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "games_by_track" ON "games" USING btree ("playlist_id","track_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "playlist_tracks_by_track" ON "playlist_tracks" USING btree ("playlist_id","track_id");--> statement-breakpoint
CREATE UNIQUE INDEX "playlists_one_main" ON "playlists" USING btree ("source") WHERE "playlists"."source" = 'main';