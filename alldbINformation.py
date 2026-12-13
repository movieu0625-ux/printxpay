import sqlite3
import os

def print_all_db_info():
    db_path = os.path.join('data', 'printxpay.sqlite')
    
    if not os.path.exists(db_path):
        print(f"Error: Database file not found at {db_path}")
        return

    try:
        # Connect to the SQLite database
        conn = sqlite3.connect(db_path)
        cursor = conn.cursor()

        # Get all table names
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
        tables = cursor.fetchall()

        if not tables:
            print("No tables found in the database.")
            return

        print(f"{'='*60}")
        print(f"DATABASE INFORMATION: {db_path}")
        print(f"{'='*60}\n")

        for table_name in tables:
            table_name = table_name[0]
            print(f"TABLE: {table_name}")
            print(f"{'-'*len(table_name)*2}")

            # Get column names
            cursor.execute(f"PRAGMA table_info({table_name});")
            columns = [col[1] for col in cursor.fetchall()]
            
            # Print column headers
            print(" | ".join(columns))
            print("-" * (sum(len(c) for c in columns) + 3 * (len(columns) - 1)))

            # Get all rows from the table
            cursor.execute(f"SELECT * FROM {table_name};")
            rows = cursor.fetchall()

            if not rows:
                print(" (No data in this table)")
            else:
                for row in rows:
                    print(" | ".join(map(str, row)))
            
            print("\n")

        conn.close()
    except sqlite3.Error as e:
        print(f"SQLite error: {e}")
    except Exception as e:
        print(f"An unexpected error occurred: {e}")

if __name__ == "__main__":
    print_all_db_info()
