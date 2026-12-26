// Compile alongside installer/setup.cs with /main:SetupFormTest, using the .NET Framework compiler.
using System;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

static class SetupFormTest
{
    [STAThread]
    static void Main()
    {
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var type = typeof(SetupForm);
        var custom = Path.Combine(Environment.CurrentDirectory, "测试 安装");
        using (SetupForm form = new SetupForm(false, custom))
        {
            type.GetMethod("OnShown", flags).Invoke(form, new object[] { EventArgs.Empty });
            if ((bool)type.GetField("workerStarted", flags).GetValue(form)) throw new Exception("Started before confirmation");
            var box = (TextBox)type.GetField("dirBox", flags).GetValue(form);
            if (box.Text != custom || box.ReadOnly) throw new Exception("Path not editable");
            foreach (var name in new[] { "browseButton", "installButton", "cancelButton" })
                if (!((Button)type.GetField(name, flags).GetValue(form)).Enabled) throw new Exception(name);
            Console.WriteLine("PASS: editable custom path, browse/install/cancel, no install before confirmation");
        }
    }
}
