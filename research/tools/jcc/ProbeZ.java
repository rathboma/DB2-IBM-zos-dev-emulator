import java.sql.*;
import java.util.*;

public class ProbeZ {
  static void step(String n, Runnable r) { try { r.run(); } catch (RuntimeException e) { System.out.println(n + " FAILED: " + e.getCause()); } }
  interface X { void run() throws Exception; }
  static void s(String n, X x) { try { x.run(); } catch (SQLException e) { System.out.println(n + " SQLException: " + e.getErrorCode() + " " + e.getSQLState() + " " + e.getMessage()); } catch (Exception e) { System.out.println(n + " EXC: " + e); } }
  public static void main(String[] a) throws Exception {
    Properties p = new Properties();
    p.put("user", System.getProperty("u", "tstuser")); p.put("password", System.getProperty("pw", "fakepw"));
    p.put("traceLevel", "-1"); p.put("traceFile", System.getProperty("trace")); p.put("traceFileAppend", "false");
    for (String kv : System.getProperty("extra", "").split(";")) if (kv.contains("=")) { String[] x = kv.split("=", 2); p.put(x[0], x[1]); }
    String mode = System.getProperty("mode", "full");
    Connection c;
    try { c = DriverManager.getConnection(a[0], p); } catch (SQLException e) { System.out.println("CONNECT FAIL: " + e.getErrorCode() + " " + e.getSQLState() + " " + e.getMessage()); return; }
    DatabaseMetaData md = c.getMetaData();
    System.out.println("product=" + md.getDatabaseProductName() + " ver=" + md.getDatabaseProductVersion() + " major=" + md.getDatabaseMajorVersion() + "." + md.getDatabaseMinorVersion());
    if (mode.contains("query")) s("query", () -> {
      try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery("SELECT I, R, F, D, V, DT, TM, TS FROM ZTEST")) {
        ResultSetMetaData m = rs.getMetaData();
        while (rs.next()) for (int i = 1; i <= m.getColumnCount(); i++) {
          String extra = "";
          int t = m.getColumnType(i);
          if (t == Types.DOUBLE || t == Types.REAL || t == Types.FLOAT) extra = " double=" + rs.getDouble(i) + " bits=" + Long.toHexString(Double.doubleToRawLongBits(rs.getDouble(i)));
          if (t == Types.DATE) extra = " date=" + rs.getDate(i);
          if (t == Types.TIME) extra = " time=" + rs.getTime(i);
          if (t == Types.TIMESTAMP) extra = " ts=" + rs.getTimestamp(i);
          System.out.println("  col " + m.getColumnName(i) + " " + m.getColumnTypeName(i) + " ccsid? str=" + rs.getString(i) + extra);
        }
      }
    });
    if (mode.contains("insert")) s("insert", () -> {
      c.setAutoCommit(false);
      try (PreparedStatement ps = c.prepareStatement("INSERT INTO ZTEST VALUES (?,?,?,?,?,?,?,?)")) {
        ps.setInt(1, 42); ps.setFloat(2, 1.5f); ps.setDouble(3, -2.25); ps.setBigDecimal(4, new java.math.BigDecimal("1234.56"));
        ps.setString(5, "héllo"); ps.setDate(6, java.sql.Date.valueOf("2024-02-29")); ps.setTime(7, java.sql.Time.valueOf("13:14:15"));
        ps.setTimestamp(8, java.sql.Timestamp.valueOf("2024-02-29 13:14:15.123456"));
        System.out.println("insert=" + ps.executeUpdate());
      }
      c.commit();
    });
    if (mode.contains("error")) s("error", () -> { try (Statement st = c.createStatement()) { st.executeQuery("SELECT * FROM NO_SUCH_TABLE"); } });
    if (mode.contains("clientinfo")) s("clientinfo", () -> {
      c.setClientInfo("ApplicationName", "probeapp"); c.setClientInfo("ClientUser", "enduser1"); c.setClientInfo("ClientHostname", "wks1");
      c.setClientInfo("ClientAccountingInformation", "acct42");
      try (Statement st = c.createStatement()) { st.executeUpdate("UPDATE ZTEST SET I = 1"); }
    });
    if (mode.contains("isolation")) s("isolation", () -> {
      for (int iso : new int[]{Connection.TRANSACTION_READ_UNCOMMITTED, Connection.TRANSACTION_SERIALIZABLE}) {
        c.setTransactionIsolation(iso);
        try (Statement st = c.createStatement()) { st.executeUpdate("UPDATE ZTEST SET I = " + iso); }
      }
    });
    if (mode.contains("tables")) s("tables", () -> { try (ResultSet rs = md.getTables(null, "SYSIBM", "SYSTABLES", null)) { while (rs.next()) System.out.println("table " + rs.getString(3)); } });
    s("close", () -> { c.rollback(); c.close(); });
  }
}
