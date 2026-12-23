
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "account_tombstones": {
                  Row: {
                    "banned_loop_ids": string[],"caps": Json,"created_at": string,"email_hash": string,"expires_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "banned_loop_ids"?: string[],"caps"?: Json,"created_at"?: string,"email_hash": string,"expires_at": string
                  }
                  Update: {
                    "banned_loop_ids"?: string[],"caps"?: Json,"created_at"?: string,"email_hash"?: string,"expires_at"?: string
                  }
                  Relationships: [

                  ]
                },"allowed_external_emails": {
                  Row: {
                    "created_at": string | null,"description": string | null,"email": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"description"?: string | null,"email": string
                  }
                  Update: {
                    "created_at"?: string | null,"description"?: string | null,"email"?: string
                  }
                  Relationships: [
                    
                  ]
                },"chat_read_state": {
                  Row: {
                    "last_read_at": string,"loop_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "last_read_at"?: string,"loop_id": string,"user_id": string
                  }
                  Update: {
                    "last_read_at"?: string,"loop_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "chat_read_state_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "chat_read_state_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    }
                  ]
                },"emergency_contacts": {
                  Row: {
                    "created_at": string | null,"id": string,"name": string,"phone": string,"relation": string | null,"updated_at": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"id"?: string,"name": string,"phone": string,"relation"?: string | null,"updated_at"?: string | null,"user_id": string
                  }
                  Update: {
                    "created_at"?: string | null,"id"?: string,"name"?: string,"phone"?: string,"relation"?: string | null,"updated_at"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"expected_fares": {
                  Row: {
                    "created_at": string | null,"expected_fare": number,"from_location": string,"id": string,"to_location": string,"user_id": string,"vehicle_type": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"expected_fare": number,"from_location": string,"id"?: string,"to_location": string,"user_id": string,"vehicle_type"?: string | null
                  }
                  Update: {
                    "created_at"?: string | null,"expected_fare"?: number,"from_location"?: string,"id"?: string,"to_location"?: string,"user_id"?: string,"vehicle_type"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "expected_fares_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loop_bans": {
                  Row: {
                    "banned_by": string | null,"created_at": string | null,"loop_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "banned_by"?: string | null,"created_at"?: string | null,"loop_id": string,"user_id": string
                  }
                  Update: {
                    "banned_by"?: string | null,"created_at"?: string | null,"loop_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loop_bans_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loop_bans_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loop_members": {
                  Row: {
                    "joined_at": string | null,"loop_id": string,"phone_shared": boolean,"phone_shared_at": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "joined_at"?: string | null,"loop_id": string,"phone_shared"?: boolean,"phone_shared_at"?: string | null,"user_id": string
                  }
                  Update: {
                    "joined_at"?: string | null,"loop_id"?: string,"phone_shared"?: boolean,"phone_shared_at"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fk_loop_members_user_id"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loop_members_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    }
                  ]
                },"loop_participants": {
                  Row: {
                    "id": string,"joined_at": string | null,"loop_id": string | null,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"joined_at"?: string | null,"loop_id"?: string | null,"user_id"?: string | null
                  }
                  Update: {
                    "id"?: string,"joined_at"?: string | null,"loop_id"?: string | null,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "loop_participants_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loop_participants_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loops": {
                  Row: {
                    "category": string | null,"created_at": string | null,"creator_id": string | null,"departure_time": string | null,"destination": string,"expires_at": string,"gender_preference": string,"host_edited_at": string | null,"phone_reset_at": string | null,"id": string,"is_driver_offering": boolean | null,"is_female_only": boolean | null,"participants_limit": number,"purpose": string | null,"start_point": string | null,"start_time_type": string | null,"status": string | null,"status_changed_at": string,"total_fare": number | null,"vehicle_type": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "category"?: string | null,"created_at"?: string | null,"creator_id"?: string | null,"departure_time"?: string | null,"destination": string,"expires_at": string,"gender_preference"?: string,"host_edited_at"?: string | null,"phone_reset_at"?: string | null,"id"?: string,"is_driver_offering"?: boolean | null,"is_female_only"?: boolean | null,"participants_limit"?: number,"purpose"?: string | null,"start_point"?: string | null,"start_time_type"?: string | null,"status"?: string | null,"status_changed_at"?: string,"total_fare"?: number | null,"vehicle_type"?: string | null
                  }
                  Update: {
                    "category"?: string | null,"created_at"?: string | null,"creator_id"?: string | null,"departure_time"?: string | null,"destination"?: string,"expires_at"?: string,"gender_preference"?: string,"host_edited_at"?: string | null,"phone_reset_at"?: string | null,"id"?: string,"is_driver_offering"?: boolean | null,"is_female_only"?: boolean | null,"participants_limit"?: number,"purpose"?: string | null,"start_point"?: string | null,"start_time_type"?: string | null,"status"?: string | null,"status_changed_at"?: string,"total_fare"?: number | null,"vehicle_type"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fk_loops_creator_id"
      columns: ["creator_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"messages": {
                  Row: {
                    "content": string,"created_at": string | null,"edited_at": string | null,"id": string,"kind": string,"loop_id": string | null,"payload": Json | null,"reactions": Json | null,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "content": string,"created_at"?: string | null,"edited_at"?: string | null,"id"?: string,"kind"?: string,"loop_id"?: string | null,"payload"?: Json | null,"reactions"?: Json | null,"user_id"?: string | null
                  }
                  Update: {
                    "content"?: string,"created_at"?: string | null,"edited_at"?: string | null,"id"?: string,"kind"?: string,"loop_id"?: string | null,"payload"?: Json | null,"reactions"?: Json | null,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fk_messages_profiles"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "messages_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    }
                  ]
                },"profile_contacts": {
                  Row: {
                    "phone_number": string,"updated_at": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "phone_number": string,"updated_at"?: string | null,"user_id": string
                  }
                  Update: {
                    "phone_number"?: string,"updated_at"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "avatar_url": string | null,"bio": string | null,"display_name": string | null,"gender": string | null,"id": string,"is_student_verified": boolean | null,"phone_number": string | null,"reg_no": string | null,"theme": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "avatar_url"?: string | null,"bio"?: string | null,"display_name"?: string | null,"gender"?: string | null,"id": string,"is_student_verified"?: boolean | null,"phone_number"?: string | null,"reg_no"?: string | null,"theme"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "avatar_url"?: string | null,"bio"?: string | null,"display_name"?: string | null,"gender"?: string | null,"id"?: string,"is_student_verified"?: boolean | null,"phone_number"?: string | null,"reg_no"?: string | null,"theme"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"push_subscriptions": {
                  Row: {
                    "auth": string,"created_at": string,"endpoint": string,"id": string,"p256dh": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auth": string,"created_at"?: string,"endpoint": string,"id"?: string,"p256dh": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "auth"?: string,"created_at"?: string,"endpoint"?: string,"id"?: string,"p256dh"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
                      foreignKeyName: "push_subscriptions_user_id_fkey"
                      columns: ["user_id"]
                      isOneToOne: false
                      referencedRelation: "profiles"
                      referencedColumns: ["id"]
                    }
                  ]
                },"trusted_vehicles": {
                  Row: {
                    "created_at": string | null,"driver_name": string,"expected_fare": number | null,"from_location": string | null,"id": string,"phone_number": string,"to_location": string | null,"user_id": string,"vehicle_type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"driver_name": string,"expected_fare"?: number | null,"from_location"?: string | null,"id"?: string,"phone_number": string,"to_location"?: string | null,"user_id": string,"vehicle_type": string
                  }
                  Update: {
                    "created_at"?: string | null,"driver_name"?: string,"expected_fare"?: number | null,"from_location"?: string | null,"id"?: string,"phone_number"?: string,"to_location"?: string | null,"user_id"?: string,"vehicle_type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "trusted_vehicles_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"shared_trusted_drivers": {
                  Row: {
                    "added_by": string | null,"created_at": string,"driver_name": string,"id": string,"is_hidden": boolean,"phone_normalized": string,"phone_number": string,"vehicle_type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "added_by"?: string | null,"created_at"?: string,"driver_name": string,"id"?: string,"is_hidden"?: boolean,"phone_number": string,"vehicle_type": string
                  }
                  Update: {
                    "added_by"?: string | null,"created_at"?: string,"driver_name"?: string,"id"?: string,"is_hidden"?: boolean,"phone_number"?: string,"vehicle_type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shared_trusted_drivers_added_by_fkey"
      columns: ["added_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"shared_driver_votes": {
                  Row: {
                    "created_at": string,"driver_id": string,"updated_at": string,"vote": number,"voter_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"driver_id": string,"updated_at"?: string,"vote": number,"voter_id": string
                  }
                  Update: {
                    "created_at"?: string,"driver_id"?: string,"updated_at"?: string,"vote"?: number,"voter_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shared_driver_votes_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "shared_trusted_drivers"
      referencedColumns: ["id"]
    },
                    {
      foreignKeyName: "shared_driver_votes_voter_id_fkey"
      columns: ["voter_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"shared_driver_reports": {
                  Row: {
                    "created_at": string,"driver_id": string,"id": string,"reason": string | null,"reporter_id": string,"resolution": string | null,"resolved_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"driver_id": string,"id"?: string,"reason"?: string | null,"reporter_id": string,"resolution"?: string | null,"resolved_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"driver_id"?: string,"id"?: string,"reason"?: string | null,"reporter_id"?: string,"resolution"?: string | null,"resolved_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "shared_driver_reports_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "shared_trusted_drivers"
      referencedColumns: ["id"]
    },
                    {
      foreignKeyName: "shared_driver_reports_reporter_id_fkey"
      columns: ["reporter_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"route_alerts": {
                  Row: {
                    "created_at": string,"from_location": string,"id": string,"to_location": string,"travel_date": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"from_location": string,"id"?: string,"to_location": string,"travel_date": string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"from_location"?: string,"id"?: string,"to_location"?: string,"travel_date"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "route_alerts_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"departure_reminder_log": {
                  Row: {
                    "kind": string,"loop_id": string,"sent_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "kind": string,"loop_id": string,"sent_at"?: string,"user_id": string
                  }
                  Update: {
                    "kind"?: string,"loop_id"?: string,"sent_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "departure_reminder_log_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "departure_reminder_log_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"route_alert_notifications": {
                  Row: {
                    "alert_id": string,"loop_id": string,"sent_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "alert_id": string,"loop_id": string,"sent_at"?: string,"user_id": string
                  }
                  Update: {
                    "alert_id"?: string,"loop_id"?: string,"sent_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "route_alert_notifications_alert_id_fkey"
      columns: ["alert_id"]
isOneToOne: false
      referencedRelation: "route_alerts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "route_alert_notifications_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "route_alert_notifications_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"user_reports": {
                  Row: {
                    "category": string,"created_at": string,"id": string,"loop_id": string | null,"note": string | null,"reported_id": string,"reporter_id": string,"resolution": string | null,"resolved_at": string | null,"withdrawn_at": string | null,"counted_at": string | null,"cluster_event_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"created_at"?: string,"id"?: string,"loop_id"?: string | null,"note"?: string | null,"reported_id": string,"reporter_id": string,"resolution"?: string | null,"resolved_at"?: string | null
                  }
                  Update: {
                    "category"?: string,"created_at"?: string,"id"?: string,"loop_id"?: string | null,"note"?: string | null,"reported_id"?: string,"reporter_id"?: string,"resolution"?: string | null,"resolved_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "user_reports_loop_id_fkey"
      columns: ["loop_id"]
isOneToOne: false
      referencedRelation: "loops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "user_reports_reported_id_fkey"
      columns: ["reported_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "user_reports_reporter_id_fkey"
      columns: ["reporter_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"user_blocks": {
                  Row: {
                    "blocked_id": string,"blocker_id": string,"created_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "blocked_id": string,"blocker_id": string,"created_at"?: string
                  }
                  Update: {
                    "blocked_id"?: string,"blocker_id"?: string,"created_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "user_blocks_blocked_id_fkey"
      columns: ["blocked_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "user_blocks_blocker_id_fkey"
      columns: ["blocker_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },
            "ride_participation": {
                  Row: { "id": string,"loop_id": string | null,"user_id": string,"role": string,"departure_time": string,"joined_at": string,"left_at": string | null,"created_at": string }
                  ComputedFields: never
                  Insert: { "id": string,"loop_id": string | null,"user_id": string,"role": string,"departure_time": string,"joined_at": string,"left_at": string | null,"created_at": string }
                  Update: { "id"?: string,"loop_id"?: string | null,"user_id"?: string,"role"?: string,"departure_time"?: string,"joined_at"?: string,"left_at"?: string | null,"created_at"?: string }
                  Relationships: []
                },
            "trust_events": {
                  Row: { "id": string,"subject_id": string,"actor_id": string | null,"kind": string,"points": number,"loop_id": string | null,"dedupe_key": string,"created_at": string,"expires_at": string,"consumed_at": string | null,"consumed_by_warning_id": string | null,"retracted_at": string | null }
                  ComputedFields: never
                  Insert: { "id": string,"subject_id": string,"actor_id": string | null,"kind": string,"points": number,"loop_id": string | null,"dedupe_key": string,"created_at": string,"expires_at": string,"consumed_at": string | null,"consumed_by_warning_id": string | null,"retracted_at": string | null }
                  Update: { "id"?: string,"subject_id"?: string,"actor_id"?: string | null,"kind"?: string,"points"?: number,"loop_id"?: string | null,"dedupe_key"?: string,"created_at"?: string,"expires_at"?: string,"consumed_at"?: string | null,"consumed_by_warning_id"?: string | null,"retracted_at"?: string | null }
                  Relationships: []
                },
            "trust_warnings": {
                  Row: { "id": string,"subject_id": string,"points_at_warning": number,"source_kinds": string[],"created_at": string,"acknowledged_at": string | null }
                  ComputedFields: never
                  Insert: { "id": string,"subject_id": string,"points_at_warning": number,"source_kinds": string[],"created_at": string,"acknowledged_at": string | null }
                  Update: { "id"?: string,"subject_id"?: string,"points_at_warning"?: number,"source_kinds"?: string[],"created_at"?: string,"acknowledged_at"?: string | null }
                  Relationships: []
                },
            "user_notifications": {
                  Row: { "id": string,"user_id": string,"kind": string,"loop_id": string | null,"payload": Json,"dedupe_key": string | null,"read_at": string | null,"push_status": string,"push_attempts": number,"created_at": string }
                  ComputedFields: never
                  Insert: { "id": string,"user_id": string,"kind": string,"loop_id": string | null,"payload": Json,"dedupe_key": string | null,"read_at": string | null,"push_status": string,"push_attempts": number,"created_at": string }
                  Update: { "id"?: string,"user_id"?: string,"kind"?: string,"loop_id"?: string | null,"payload"?: Json,"dedupe_key"?: string | null,"read_at"?: string | null,"push_status"?: string,"push_attempts"?: number,"created_at"?: string }
                  Relationships: []
                },
            "user_sanctions": {
                  Row: { "id": string,"user_id": string,"kind": string,"reason": string | null,"created_at": string,"expires_at": string | null,"lifted_at": string | null }
                  ComputedFields: never
                  Insert: { "id": string,"user_id": string,"kind": string,"reason": string | null,"created_at": string,"expires_at": string | null,"lifted_at": string | null }
                  Update: { "id"?: string,"user_id"?: string,"kind"?: string,"reason"?: string | null,"created_at"?: string,"expires_at"?: string | null,"lifted_at"?: string | null }
                  Relationships: []
                },
            "ride_waitlist": {
                  Row: { "id": string,"loop_id": string,"user_id": string,"status": string,"created_at": string,"offered_at": string | null,"offer_expires_at": string | null,"resolved_at": string | null }
                  ComputedFields: never
                  Insert: { "id": string,"loop_id": string,"user_id": string,"status": string,"created_at": string,"offered_at": string | null,"offer_expires_at": string | null,"resolved_at": string | null }
                  Update: { "id"?: string,"loop_id"?: string,"user_id"?: string,"status"?: string,"created_at"?: string,"offered_at"?: string | null,"offer_expires_at"?: string | null,"resolved_at"?: string | null }
                  Relationships: []
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "admin_moderate_driver":
{ Args: { "p_action": string; "p_driver_id": string }; Returns: Json
                           },
"admin_resolve_driver_report":
{ Args: { "p_report_id": string; "p_resolution": string }; Returns: Json
                           },
"admin_resolve_user_report":
{ Args: { "p_report_id": string; "p_resolution": string }; Returns: boolean
                           },
"purge_old_reports":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
            "cleanup_old_rides":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"cleanup_unconfirmed_users":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"count_external_users":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"delete_loop":
{ Args: { "loop_id": string }; Returns: {
              "cancelled_id": string,"new_status": string
            }[]
                           },
"expire_old_loops":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"get_expected_fares":
{ Args: Record<PropertyKey, never>; Returns: {
              "avatar_url": string | null,"created_at": string,"display_name": string | null,"expected_fare": number,"from_location": string,"id": string,"to_location": string,"user_id": string | null,"vehicle_type": string | null
}[] },
"is_banned_from_loop":
{ Args: { "p_loop_id": string }; Returns: boolean
                           },
"get_unread_loop_ids":
{ Args: Record<PropertyKey, never>; Returns: {
              "loop_id": string
            }[]
                           },
"mark_chat_read":
{ Args: { "p_loop_id": string }; Returns: string | null
                           },
"set_loop_phone_sharing":
{ Args: { "p_loop_id": string; "p_shared": boolean }; Returns: boolean
                           },
"get_loop_contacts":
{ Args: { "target_loop_id": string }; Returns: {
              "phone_number": string,"user_id": string
            }[]
                           },
"add_shared_trusted_driver":
{ Args: { "p_driver_name": string; "p_vehicle_type": string; "p_phone_number": string }; Returns: {
              "created": boolean,"id": string
            }[]
                           },
"get_shared_trusted_drivers":
{ Args: Record<PropertyKey, never>; Returns: {
              "added_by": string | null,"created_at": string,"downvotes": number | null,"driver_name": string,"id": string,"is_mine": boolean,"my_vote": number | null,"phone_normalized": string,"phone_number": string,"rating_percent": number | null,"upvotes": number | null,"vehicle_type": string,"vote_count": number | null
            }[]
                           },
"health_check":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"purge_old_data":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"purge_reminder_data":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"tools_delete_user_assets":
{ Args: { "p_user_id": string }; Returns: undefined
                           },
"sync_emergency_contacts":
{ Args: { "contacts_payload": Json }; Returns: {
              "id": string,"name": string,"phone": string,"relation": string
            }[]
                           },
"get_display_profiles":
{ Args: { "p_ids": string[] }; Returns: {
              "avatar_url": string | null,"display_name": string | null,"id": string,"is_student_verified": boolean | null
            }[]
                           },
"get_loop_member_counts":
{ Args: { "p_loop_ids": string[] }; Returns: {
              "loop_id": string,"member_count": number
            }[]
                           },
"get_loop_roster":
{ Args: { "p_loop_id": string }; Returns: {
              "avatar_url": string | null,"bio": string | null,"display_name": string | null,"gender": string | null,"is_student_verified": boolean | null,"joined_at": string | null,"reg_no": string | null,"user_id": string
            }[]
                           }

"submit_report":
{ Args: { "p_reported_id": string; "p_category": string; "p_note": string | null; "p_loop_id": string }; Returns: string
                           },
"undo_report":
{ Args: { "p_report_id": string }; Returns: boolean
                           },
"my_active_report":
{ Args: { "p_reported_id": string; "p_loop_id": string }; Returns: string | null
                           },
"mark_no_show":
{ Args: { "p_loop_id": string; "p_user_id": string }; Returns: boolean
                           },
"unmark_no_show":
{ Args: { "p_loop_id": string; "p_user_id": string }; Returns: boolean
                           },
"my_no_show_marks":
{ Args: { "p_loop_id": string }; Returns: { "user_id": string }[]
                           },
"acknowledge_warning":
{ Args: { "p_warning_id": string }; Returns: boolean
                           },
"mark_notifications_read":
{ Args: { "p_ids"?: string[] | null }; Returns: number
                           },
"my_trust_status":
{ Args: Record<PropertyKey, never>; Returns: { "active_points": number,"unacknowledged_warnings": number,"sanctioned": boolean,"unread_notifications": number }[]
                           },
"admin_ban_user":
{ Args: { "p_user_id": string; "p_reason"?: string | null; "p_days"?: number | null }; Returns: string
                           },
"admin_lift_ban":
{ Args: { "p_user_id": string }; Returns: boolean
                           },
"purge_trust_data":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"join_waitlist":
{ Args: { "p_loop_id": string }; Returns: { "status": string,"queue_position": number,"offer_expires_at": string | null }[]
                           },
"leave_waitlist":
{ Args: { "p_loop_id": string }; Returns: boolean
                           },
"claim_waitlist_seat":
{ Args: { "p_loop_id": string }; Returns: boolean
                           },
"get_waitlist_status":
{ Args: { "p_loop_id": string }; Returns: { "my_status": string | null,"my_position": number | null,"offer_expires_at": string | null,"queue_count": number | null,"is_full": boolean }[]
                           },
"expire_waitlist_offers":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"get_my_blocked_people":
{ Args: Record<PropertyKey, never>; Returns: { "user_id": string,"display_name": string | null,"avatar_url": string | null,"blocked_at": string }[]
                           },
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
